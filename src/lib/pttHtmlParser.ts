import { createPttHtmlParser, type HtmlDocAdapter } from '../../shared/pttHtmlParser';
import { tokenizeCommentText } from '../../shared/pttParserCore';

export { tokenizeCommentText };

let sharedDomParser: DOMParser | null = null;

function createDomDocAdapter(html: string): HtmlDocAdapter<Node, Element> {
  if (!sharedDomParser) {
    sharedDomParser = new DOMParser();
  }
  const doc = sharedDomParser.parseFromString(html, 'text/html');
  return {
    queryAll(scope, selector) {
      return Array.from((scope ?? doc).querySelectorAll(selector));
    },
    queryOne(scope, selector) {
      return (scope ?? doc).querySelector(selector);
    },
    elementChildren(el) {
      return Array.from(el.children);
    },
    forEachChildNode(el, visitor) {
      el.childNodes.forEach((child) => visitor(child));
    },
    isTextNode(node) {
      return node.nodeType === 3;
    },
    isElementNode(node): node is Element {
      return node.nodeType === 1;
    },
    textNodeValue(node) {
      return node.textContent || '';
    },
    tagName(el) {
      return el.tagName.toLowerCase();
    },
    attr(el, name) {
      return el.getAttribute(name);
    },
    hasAttr(el, name) {
      return el.hasAttribute(name);
    },
    hasClass(el, className) {
      return el.classList.contains(className);
    },
    id(el) {
      return el.id;
    },
    text(el) {
      return el.textContent || '';
    },
  };
}

const domParser = createPttHtmlParser(createDomDocAdapter);

export const parseHotBoardsDom = domParser.parseHotBoards;
export const parseBoardClassDom = domParser.parseBoardClass;
export const parseBoardPageDom = domParser.parseBoardPage;
export const parseArticleDom = domParser.parseArticle;
export const parsePushDeltaDom = domParser.parsePushDelta;
