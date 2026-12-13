import { describe, expect, it } from 'vitest';
import { parseWikiTarget } from './wikilink-context';

describe('parseWikiTarget', () => {
    it('owns the second bracket, the closing pair and only this link', () => {
        expect(parseWikiTarget('[[', 2)).toMatchObject({ from: 0, to: 2, query: '' });
        expect(parseWikiTarget('см. [[идея]] дальше', 10)).toMatchObject({ from: 4, to: 12, query: 'идея' });
        expect(parseWikiTarget('[[a]] [[b]]', 9)).toMatchObject({ from: 6, to: 11, query: 'b' });
        expect(parseWikiTarget('[[план|текст]]', 6)).toMatchObject({
            from: 0,
            to: 14,
            query: 'план',
            alias: 'текст',
        });
        expect(parseWikiTarget('[[план работ]]', 6)).toMatchObject({ query: 'план работ', to: 14 });
        expect(parseWikiTarget('[[тест после', 6)).toMatchObject({ query: 'тест', to: 6 });
        expect(parseWikiTarget('[[тест]', 6)).toMatchObject({ query: 'тест', to: 7 });
    });
    it.each([
        '![[фото',
        '\\[[пример',
        '[[цель#раздел',
        '[[цель^блок',
        '[[план|текст',
        '[[ссылка]]',
        '[[цель]дальше',
        '[[[',
        'обычный текст',
        '`код [[текст',
    ])('ignores %s', (text) => {
        expect(parseWikiTarget(text, text.length)).toBeNull();
    });
    it('preserves escaped table separators outside of the query', () => {
        expect(parseWikiTarget('| [[план\\|текст]] |', 8)).toMatchObject({
            query: 'план',
            alias: 'текст',
            aliasSeparator: '\\|',
        });
    });
    it('leaves the heading, block or next link to Obsidian', () => {
        expect(parseWikiTarget('[[цель#раздел]]', 4)).toBeNull();
        expect(parseWikiTarget('[[цель^блок]]', 6)).toBeNull();
        expect(parseWikiTarget('[[ab [[cd]]', 4)).toMatchObject({ to: 4, query: 'ab' });
        expect(parseWikiTarget('`code` [[ok', 11)).toMatchObject({ query: 'ok' });
    });
});
