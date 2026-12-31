import * as cheerio from 'cheerio';
import type { AnyNode, Element } from 'domhandler';
import { createPttHtmlParser, type HtmlDocAdapter } from '../shared/pttHtmlParser.js';
import {
  classifyUrl,
  isOver18Html,
  parsePushScore,
  tokenizeCommentText,
  tokenizeTextWithUrls,
} from '../shared/pttParserCore.js';

export { classifyUrl, parsePushScore, tokenizeCommentText, tokenizeTextWithUrls };

export function isOver18Page(html: string): boolean {
  return isOver18Html(html);
}

function isTagElement(node: AnyNode): node is Element {
  return node.type === 'tag';
}

function hasHtmlClassToken(raw: string | undefined, className: string): boolean {
  if (!raw) return false;
  const len = className.length;
  const rawLen = raw.length;
  let pos = 0;
  while ((pos = raw.indexOf(className, pos)) !== -1) {
    const beforeOk = pos === 0 || raw.charCodeAt(pos - 1) <= 32;
    const afterPos = pos + len;
    const afterOk = afterPos === rawLen || raw.charCodeAt(afterPos) <= 32;
    if (beforeOk && afterOk) return true;
    pos = afterPos;
  }
  return false;
}

function fastNodeText(node: AnyNode): string {
  if (node.type === 'text') return (node as { data?: string }).data || '';
  if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style') return '';
  const children = (node as Element).children;
  if (!children || children.length === 0) return '';
  if (children.length === 1 && children[0].type === 'text') {
    return (children[0] as { data?: string }).data || '';
  }
  let out = '';
  for (let i = 0; i < children.length; i++) {
    out += fastNodeText(children[i]);
  }
  return out;
}

function createCheerioDocAdapter(html: string): HtmlDocAdapter<AnyNode, Element> {
  const $ = cheerio.load(html);
  return {
    queryAll(scope, selector) {
      const $nodes = scope ? $(scope).find(selector) : $(selector);
      const out: Element[] = [];
      for (let i = 0; i < $nodes.length; i++) {
        const node = $nodes[i];
        if (isTagElement(node)) out.push(node);
      }
      return out;
    },
    queryOne(scope, selector) {
      const $nodes = scope ? $(scope).find(selector) : $(selector);
      for (let i = 0; i < $nodes.length; i++) {
        const node = $nodes[i];
        if (isTagElement(node)) return node;
      }
      return null;
    },
    elementChildren(el) {
      const out: Element[] = [];
      for (const child of el.children) {
        if (isTagElement(child)) out.push(child);
      }
      return out;
    },
    forEachChildNode(el, visitor) {
      for (const child of el.children) {
        visitor(child);
      }
    },
    isTextNode(node) {
      return node.type === 'text';
    },
    isElementNode: isTagElement,
    textNodeValue(node) {
      return (node as { data?: string }).data || '';
    },
    tagName(el) {
      return el.name.toLowerCase();
    },
    attr(el, name) {
      return Object.prototype.hasOwnProperty.call(el.attribs, name) ? el.attribs[name] : null;
    },
    hasAttr(el, name) {
      return Object.prototype.hasOwnProperty.call(el.attribs, name);
    },
    hasClass(el, className) {
      return hasHtmlClassToken(el.attribs.class, className);
    },
    id(el) {
      return el.attribs.id || '';
    },
    text(el) {
      return fastNodeText(el);
    },
    extractLegacyPush(el) {
      let rawTag = '';
      let userId = '';
      let content = '';
      let ipDatetime = '';
      let sawTag = false;
      let sawUserId = false;
      let sawContent = false;
      let sawIpDatetime = false;
      const children = el.children;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (child.type !== 'tag') continue;
        const cls = (child as Element).attribs.class;
        if (!cls || cls.indexOf('push-') === -1) {
          // Non-push wrapper element may contain nested push-* spans; fall back to selector scan for exact DOMParser parity.
          return null;
        }
        let matched = false;
        if (!sawTag && hasHtmlClassToken(cls, 'push-tag')) {
          rawTag = fastNodeText(child);
          sawTag = true;
          matched = true;
        }
        if (!sawUserId && hasHtmlClassToken(cls, 'push-userid')) {
          userId = fastNodeText(child);
          sawUserId = true;
          matched = true;
        }
        if (!sawContent && hasHtmlClassToken(cls, 'push-content')) {
          content = fastNodeText(child);
          sawContent = true;
          matched = true;
        }
        if (!sawIpDatetime && hasHtmlClassToken(cls, 'push-ipdatetime')) {
          ipDatetime = fastNodeText(child);
          sawIpDatetime = true;
          matched = true;
        }
        if (!matched) {
          return null;
        }
      }
      if (!sawUserId || !sawContent) return null;
      return { rawTag, userId, content, ipDatetime };
    },
  };
}

const cheerioParser = createPttHtmlParser(createCheerioDocAdapter);

export const parseHotBoards = cheerioParser.parseHotBoards;
export const parseBoardClass = cheerioParser.parseBoardClass;
export const parseBoardPage = cheerioParser.parseBoardPage;
export const parseArticle = cheerioParser.parseArticle;
export const parsePushDelta = cheerioParser.parsePushDelta;
