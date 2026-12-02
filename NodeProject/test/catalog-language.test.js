import test from 'node:test';
import assert from 'node:assert/strict';
import {catalogLocale} from '../src/catalog.js';
test('catalog language follows the interface independently of storefront', () => {
    for (const [input, expected] of [['zh-Hans','zh_cn'],['zh-CN','zh_cn'],['zh-Hant','zh_tw'],['zh-HK','zh_tw'],['en','en_us'],['ja','ja_jp'],['ko','ko_kr'],['th','th_th']]) {
        assert.equal(catalogLocale(input), expected);
    }
});
