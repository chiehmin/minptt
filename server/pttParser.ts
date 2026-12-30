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
      const raw = el.attribs.class;
      if (!raw) return false;
      return raw.split(/\s+/).includes(className);
    },
    id(el) {
      return el.attribs.id || '';
    },
    text(el) {
      return $(el).text();
    },
  };
}

const cheerioParser = createPttHtmlParser(createCheerioDocAdapter);

export const parseHotBoards = cheerioParser.parseHotBoards;
export const parseBoardClass = cheerioParser.parseBoardClass;
export const parseBoardPage = cheerioParser.parseBoardPage;
export const parseArticle = cheerioParser.parseArticle;
export const parsePushDelta = cheerioParser.parsePushDelta;
