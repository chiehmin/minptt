import { describe, expect, it } from 'vitest';
import { parsePttDeepLinkUrl } from './appRouting';

describe('parsePttDeepLinkUrl', () => {
  it('parses https/http www.ptt.cc and ptt.cc article links and normalizes article IDs', () => {
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/bbs/MobileComm/M.1735000001.A.ABC.html')).toEqual({
      board: 'MobileComm',
      article: { board: 'MobileComm', id: 'M.1735000001.A.ABC' },
    });
    expect(parsePttDeepLinkUrl('http://ptt.cc/bbs/C_Chat/m.1735000001.a.0f?utm=1#push')).toEqual({
      board: 'C_Chat',
      article: { board: 'C_Chat', id: 'M.1735000001.A.0F' },
    });
    expect(parsePttDeepLinkUrl('  https://WWW.PTT.CC/bbs/Boy-Girl/G.1735000001.A.9C6.html  ')).toEqual({
      board: 'Boy-Girl',
      article: { board: 'Boy-Girl', id: 'G.1735000001.A.9C6' },
    });
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/bbs/NBA/M.1735000001.A')).toEqual({
      board: 'NBA',
      article: { board: 'NBA', id: 'M.1735000001.A' },
    });
  });

  it('parses board root and index page URLs as board-only routes', () => {
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/bbs/Stock')).toEqual({
      board: 'Stock',
      article: null,
    });
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/bbs/Stock/')).toEqual({
      board: 'Stock',
      article: null,
    });
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/bbs/Stock/index.html')).toEqual({
      board: 'Stock',
      article: null,
    });
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/bbs/Stock/index18452.html')).toEqual({
      board: 'Stock',
      article: null,
    });
  });

  it('unwraps /ask/over18?from=/bbs/... redirects safely without bypassing validation', () => {
    expect(
      parsePttDeepLinkUrl(
        'https://www.ptt.cc/ask/over18?from=%2Fbbs%2FGossiping%2FM.1735000001.A.DEF.html',
      ),
    ).toEqual({
      board: 'Gossiping',
      article: { board: 'Gossiping', id: 'M.1735000001.A.DEF' },
    });
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/ask/over18?from=%2Fbbs%2FGossiping%2Findex.html')).toEqual({
      board: 'Gossiping',
      article: null,
    });
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/ask/over18?from=%2FBBS%2FGossiping%2Findex.html')).toEqual({
      board: 'Gossiping',
      article: null,
    });
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/ask/over180?from=%2Fbbs%2FGossiping%2Findex.html')).toBeNull();
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/ask/over18?from=//evil.com/bbs/NBA')).toBeNull();
    expect(parsePttDeepLinkUrl('https://www.ptt.cc/ask/over18?from=/man/NBA/index.html')).toBeNull();
  });

  it('rejects non-PTT hosts, userinfo, non-default ports, traversal, and non-board pages', () => {
    const invalid = [
      '',
      'javascript:alert(1)',
      'https://evil.com/bbs/NBA/M.1735000001.A.ABC.html',
      'https://www.ptt.cc.evil.com/bbs/NBA/M.1735000001.A.ABC.html',
      'https://user:pass@www.ptt.cc/bbs/NBA/M.1735000001.A.ABC.html',
      'https://www.ptt.cc:8443/bbs/NBA/M.1735000001.A.ABC.html',
      'https://www.ptt.cc/bbs/hotboards.html',
      'https://www.ptt.cc/bbs/index.htm',
      'https://www.ptt.cc/bbs/../etc/passwd',
      'https://www.ptt.cc/bbs/%2e%2e/M.1735000001.A.ABC.html',
      'https://www.ptt.cc/bbs/NBA%2FStock/index.html',
      'https://www.ptt.cc/bbs/NBA\\Stock/index.html',
      'https://www.ptt.cc/bbs/NBA/search?q=lakers',
      'https://www.ptt.cc/bbs/NBA/M.1735000001.A.ABC.html/extra',
      'https://www.ptt.cc/cls/1',
    ];
    for (const url of invalid) {
      expect(parsePttDeepLinkUrl(url), url).toBeNull();
    }
  });
});
