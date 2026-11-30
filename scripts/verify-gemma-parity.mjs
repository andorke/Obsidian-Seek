#!/usr/bin/env node
// Parity gate for EmbeddingGemma-300m ONNX q4:
//   1. Exact input_ids equality: transformers.js@4.2.0 AutoTokenizer === Python tokenizers.
//   2. Same-ORT parity (cos >= 0.99999): AutoModel sentence_embedding === raw onnxruntime-node.
//   3. Cross-ORT parity (cos >= 0.995): transformers.js (ORT 1.24) vs Python bench.py (ORT 1.32);
//      note: a ~0.002 drift exists between ORT 1.24.3 and 1.32.0 GatherBlockQuantized kernels on
//      some vocab rows, whereas losing sentence_embedding drops cosine to ~0.006.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BENCH_DIR = process.env.BENCH_DIR
    || path.join(os.homedir(), 'pet_projects', 'research_other', 'obsidian-semantic-search', 'bench');
const MODELS_ROOT = path.join(BENCH_DIR, 'models');
const MODEL_DIR_NAME = 'embeddinggemma-300m-ONNX';
const TX_DIR = process.env.TX42_DIR || '/tmp/tx42-parity';
const SAME_ORT_MIN_COS = 0.99999;
const CROSS_ORT_MIN_COS = 0.995;

const CASES = [
    {
        label: 'query-ru-1',
        text: 'task: search result | query: из каких частей состоит отзыв подчинённому о его работе',
    },
    {
        label: 'query-ru-2',
        text: 'task: search result | query: бежать в турцию от мобилизации',
    },
    {
        label: 'query-ru-3',
        text: 'task: search result | query: что меня заряжает вдохновением, чтобы браться за дела',
    },
    {
        label: 'doc-ru-1',
        text: 'title: Не забыть учесть при даче обратной связи | text: Разговор должен опираться на факты, конкретные примеры поведения и понятный следующий шаг.',
    },
];

function cosine(a, b) {
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

const txPkg = path.join(TX_DIR, 'node_modules', '@huggingface', 'transformers', 'package.json');
if (!fs.existsSync(txPkg)) {
    fs.mkdirSync(TX_DIR, { recursive: true });
    console.log(`Installing @huggingface/transformers@4.2.0 into ${TX_DIR}...`);
    execFileSync('npm', ['install', '--no-save', '--silent', '@huggingface/transformers@4.2.0'], {
        cwd: TX_DIR,
        stdio: 'inherit',
    });
}

const req = createRequire(path.join(TX_DIR, 'package.json'));
const ortNode = req('onnxruntime-node');
const rawSess = await ortNode.InferenceSession.create(
    path.join(MODELS_ROOT, MODEL_DIR_NAME, 'onnx', 'model_q4.onnx'),
    { executionProviders: ['cpu'] },
);

const txEntry = pathToFileURL(path.join(TX_DIR, 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs')).href;
const { AutoModel, AutoTokenizer, env } = await import(txEntry);
env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = MODELS_ROOT + '/';

const tokenizer = await AutoTokenizer.from_pretrained(MODEL_DIR_NAME);
const model = await AutoModel.from_pretrained(MODEL_DIR_NAME, { dtype: 'q4', device: 'cpu' });

const jsResults = [];
for (const c of CASES) {
    const inputs = await tokenizer(c.text, { padding: true, truncation: true, max_length: 512 });
    const ids = Array.from(inputs.input_ids.data, Number);
    const outputs = await model(inputs);
    if (!outputs.sentence_embedding) {
        throw new Error('sentence_embedding output missing from AutoModel output');
    }
    const txVec = Array.from(outputs.sentence_embedding.data);
    const tIds = new ortNode.Tensor('int64', inputs.input_ids.data, inputs.input_ids.dims);
    const tMask = new ortNode.Tensor('int64', inputs.attention_mask.data, inputs.attention_mask.dims);
    const rawOut = await rawSess.run({ input_ids: tIds, attention_mask: tMask });
    const rawVec = Array.from(rawOut.sentence_embedding.data);
    jsResults.push({ ids, txVec, rawVec });
    for (const v of Object.values(inputs)) v?.dispose?.();
    for (const v of Object.values(outputs)) v?.dispose?.();
}

const pyBin = path.join(BENCH_DIR, '.venv', 'bin', 'python');
const pyOut = execFileSync(pyBin, ['-c', `
import json, sys
from bench import Encoder
texts = json.loads(sys.argv[1])
enc = Encoder("gemma_q4")
res = [{"ids": enc.tok.encode(s).ids, "vec": enc.encode([s])[0].tolist()} for s in texts]
print(json.dumps(res))
`, JSON.stringify(CASES.map(c => c.text))], { cwd: BENCH_DIR, encoding: 'utf8' });
const pyResults = JSON.parse(pyOut);

let minSameCos = 1;
let minCrossCos = 1;
for (let i = 0; i < CASES.length; i++) {
    const { ids: jsIds, txVec, rawVec } = jsResults[i];
    const { ids: pyIds, vec: pyVec } = pyResults[i];
    if (JSON.stringify(jsIds) !== JSON.stringify(pyIds)) {
        console.error(`FAIL: token ids mismatch on ${CASES[i].label}`);
        process.exit(1);
    }
    if (txVec.length !== 768 || pyVec.length !== 768) {
        throw new Error(`Unexpected dim for ${CASES[i].label}: js=${txVec.length} py=${pyVec.length}`);
    }
    const sameCos = cosine(txVec, rawVec);
    const crossCos = cosine(txVec, pyVec);
    minSameCos = Math.min(minSameCos, sameCos);
    minCrossCos = Math.min(minCrossCos, crossCos);
    console.log(`${CASES[i].label.padEnd(12)} ids=EXACT(${jsIds.length}) dim=768 same_ort=${sameCos.toFixed(6)} cross_ort=${crossCos.toFixed(6)}`);
}

if (minSameCos < SAME_ORT_MIN_COS) {
    console.error(`FAIL: min_same_ort_cos=${minSameCos.toFixed(6)} < ${SAME_ORT_MIN_COS}`);
    process.exit(1);
}
if (minCrossCos < CROSS_ORT_MIN_COS) {
    console.error(`FAIL: min_cross_ort_cos=${minCrossCos.toFixed(6)} < ${CROSS_ORT_MIN_COS}`);
    process.exit(1);
}
console.log(`PASS: ids=EXACT same_ort=${minSameCos.toFixed(6)} (>=${SAME_ORT_MIN_COS}) cross_ort=${minCrossCos.toFixed(6)} (>=${CROSS_ORT_MIN_COS})`);
