import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const TOP_LEVEL_TAB_VIEWS = new Set([
  'TodayView.tsx',
  'DietView.tsx',
  'DashboardView.tsx',
  'HubView.tsx',
  'WorkoutHistoryView.tsx',
]);

const PRODUCTION_ROOTS = ['src', 'apps', 'packages'];

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);

const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'android',
  'ota-dist',
  '.git',
  'coverage',
]);

const WORKSPACE_TSCONFIGS = [
  'tsconfig.json',
  'tsconfig.node.json',
  'apps/hub/tsconfig.json',
  'apps/relay/tsconfig.json',
  'apps/relay/tsconfig.test.json',
  'packages/sync-protocol/tsconfig.json',
];

const RAW_OVERFLOW_CLASS_REGEX =
  /(?:^|[\s"'`])(?:[^\s"'`]+:)*!?overflow-(?:x-|y-)?(?:auto|scroll)!?(?=$|[\s"'`])/;

const TRANSITION_ALL_REGEX =
  /(?:^|[\s"'`])(?:[^\s"'`]+:)*!?transition-all!?(?=$|[\s"'`])/;

const BORDER_LEFT_REGEX =
  /(?:^|[\s"'`])(?:[^\s"'`]+:)*!?border-l(?:-[^\s"'`]+)?!?(?=$|[\s"'`])/;

const NARROW_MAX_WIDTH_REGEX =
  /(?:^|\s)(?:(?:sm|md):)?!?max-w-(?:xs|sm|md|lg|xl|2xl|3xl)!?(?=\s|$)/;

const DESKTOP_NARROW_MAX_WIDTH_REGEX =
  /(?:^|\s)(?:lg|xl|2xl):!?max-w-(?:xs|sm|md|lg|xl|2xl|3xl)!?(?=\s|$)/;

const DESKTOP_MAX_WIDTH_NONE_REGEX =
  /(?:^|\s)lg:!?max-w-none!?(?=\s|$)/;

const INLINE_SCROLL_STYLE_PROPS = new Set([
  'overflow',
  'overflowX',
  'overflowY',
]);

const INLINE_SCROLL_VALUE_REGEX = /(?:^|\s)(?:auto|scroll)(?=\s|$)/i;

const CLASS_HELPER_CALLS = new Set([
  'cn',
  'clsx',
  'classNames',
  'classnames',
  'twMerge',
  'cva',
]);

const COMPONENT_WRAPPERS = new Set(['memo', 'forwardRef']);

// Construct forbidden tokens without embedding raw forbidden words directly.
// Allow normal Korean word '\uD1A0\uC2A4\uD2B8' (toast) via negative lookahead (?!\uD2B8).
const FORBIDDEN_BRAND_KO_REGEX = new RegExp('\uD1A0\uC2A4(?!\uD2B8)', 'g');
const FORBIDDEN_BRAND_EN_REGEX = new RegExp(`\\b${'to'}${'ss'}\\b`, 'i');
const FORBIDDEN_PROVIDER_REGEX = new RegExp(`${'cl'}${'aude'}`, 'i');

const SECRET_RULES = [
  {
    label: 'GitHub fine-grained PAT',
    regex: new RegExp(`\\b${'github'}_${'pat'}_[0-9A-Za-z_]+`),
  },
  {
    label: 'GitHub personal access token',
    regex: new RegExp(`\\b${'gh'}${'p'}_[0-9A-Za-z_]+`),
  },
  {
    label: 'GitHub OAuth token',
    regex: new RegExp(`\\b${'gh'}${'o'}_[0-9A-Za-z_]+`),
  },
  {
    label: 'Google API key',
    regex: new RegExp(`\\b${'AI'}${'za'}[0-9A-Za-z_-]{20,}`),
  },
  {
    label: 'Secret API key',
    regex: new RegExp(`\\b${'sk'}-[0-9A-Za-z_-]{20,}`),
  },
  {
    label: 'Private key block',
    regex: new RegExp(`${'PRIVATE'} ${'KEY'}`),
  },
];

function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

export function isTestFilePath(filePath) {
  const normalized = toPosixPath(filePath);
  return (
    normalized.includes('/__tests__/') ||
    normalized.includes('/test-helpers/') ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(normalized)
  );
}

function getScriptKind(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.tsx':
      return ts.ScriptKind.TSX;
    case '.ts':
      return ts.ScriptKind.TS;
    case '.jsx':
      return ts.ScriptKind.JSX;
    default:
      return ts.ScriptKind.JS;
  }
}

function getLineCol(sourceFile, pos) {
  const safePos = Math.max(0, Math.min(pos, sourceFile.text.length));
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(safePos);
  return { line: line + 1, column: character + 1 };
}

function getLineColFromOffset(content, offset) {
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < offset; i += 1) {
    if (content.charCodeAt(i) === 10) {
      line += 1;
      lastNewline = i;
    }
  }
  return { line, column: offset - lastNewline };
}

function isClassNameAttrName(name) {
  return name === 'className' || name === 'class' || name.endsWith('ClassName');
}

function unwrapExpression(expr) {
  let current = expr;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function getStaticStringValue(expr) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return null;
  if (
    ts.isStringLiteral(unwrapped) ||
    ts.isNoSubstitutionTemplateLiteral(unwrapped)
  ) {
    return unwrapped.text;
  }
  return null;
}

function getMemberChainKey(expr) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return null;
  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text;
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    const base = getMemberChainKey(unwrapped.expression);
    return base ? `${base}.${unwrapped.name.text}` : null;
  }
  if (ts.isElementAccessExpression(unwrapped)) {
    const base = getMemberChainKey(unwrapped.expression);
    const key = getStaticStringValue(unwrapped.argumentExpression);
    return base && key !== null ? `${base}.${key}` : null;
  }
  return null;
}

function indexSymbolBindings(sourceFile) {
  const bindings = new Map();

  function addBinding(key, expr) {
    if (!key || !expr) return;
    let list = bindings.get(key);
    if (!list) {
      list = [];
      bindings.set(key, list);
    }
    list.push(expr);
  }

  function indexObjectProperties(prefix, expr) {
    const unwrapped = unwrapExpression(expr);
    if (!unwrapped || !ts.isObjectLiteralExpression(unwrapped)) return;
    for (const prop of unwrapped.properties) {
      if (ts.isPropertyAssignment(prop)) {
        let propKey = null;
        if (ts.isIdentifier(prop.name)) {
          propKey = prop.name.text;
        } else if (
          ts.isStringLiteral(prop.name) ||
          ts.isNoSubstitutionTemplateLiteral(prop.name)
        ) {
          propKey = prop.name.text;
        } else if (ts.isComputedPropertyName(prop.name)) {
          propKey = getStaticStringValue(prop.name.expression);
        }
        if (propKey !== null) {
          const fullKey = `${prefix}.${propKey}`;
          addBinding(fullKey, prop.initializer);
          indexObjectProperties(fullKey, prop.initializer);
        }
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        addBinding(`${prefix}.${prop.name.text}`, prop.name);
      }
    }
  }

  function walk(node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const varName = node.name.text;
      addBinding(varName, node.initializer);
      indexObjectProperties(varName, node.initializer);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ) {
      const key = getMemberChainKey(node.left);
      if (key) {
        addBinding(key, node.right);
        indexObjectProperties(key, node.right);
      }
    }
    ts.forEachChild(node, walk);
  }

  walk(sourceFile);
  return bindings;
}

function collectClassNameStringChunks(
  node,
  out,
  symbolBindings = null,
  visited = new Set(),
) {
  if (!node) return;

  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node)
  ) {
    out.push({ text: node.text, node });
    return;
  }

  if (ts.isJsxExpression(node)) {
    if (node.expression) {
      collectClassNameStringChunks(node.expression, out, symbolBindings, visited);
    }
    return;
  }

  if (ts.isTemplateExpression(node)) {
    if (node.head.text) {
      out.push({ text: node.head.text, node: node.head });
    }
    for (const span of node.templateSpans) {
      collectClassNameStringChunks(span.expression, out, symbolBindings, visited);
      if (span.literal.text) {
        out.push({ text: span.literal.text, node: span.literal });
      }
    }
    return;
  }

  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    collectClassNameStringChunks(node.expression, out, symbolBindings, visited);
    return;
  }

  if (ts.isIdentifier(node)) {
    if (symbolBindings) {
      const bound = symbolBindings.get(node.text);
      if (bound && !visited.has(node.text)) {
        visited.add(node.text);
        for (const expr of bound) {
          collectClassNameStringChunks(expr, out, symbolBindings, visited);
        }
        visited.delete(node.text);
      }
    }
    return;
  }

  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if (symbolBindings) {
      const memberKey = getMemberChainKey(node);
      if (memberKey) {
        const bound = symbolBindings.get(memberKey);
        if (bound && !visited.has(memberKey)) {
          visited.add(memberKey);
          for (const expr of bound) {
            collectClassNameStringChunks(expr, out, symbolBindings, visited);
          }
          visited.delete(memberKey);
          return;
        }
      } else if (ts.isElementAccessExpression(node)) {
        // Dynamic property lookup such as STYLES[variant]
        const baseKey = getMemberChainKey(node.expression);
        if (baseKey && !visited.has(baseKey)) {
          const bound = symbolBindings.get(baseKey);
          if (bound) {
            visited.add(baseKey);
            for (const expr of bound) {
              collectClassNameStringChunks(expr, out, symbolBindings, visited);
            }
            visited.delete(baseKey);
            return;
          }
        }
      }
    }
    return;
  }

  if (ts.isConditionalExpression(node)) {
    collectClassNameStringChunks(node.whenTrue, out, symbolBindings, visited);
    collectClassNameStringChunks(node.whenFalse, out, symbolBindings, visited);
    return;
  }

  if (ts.isBinaryExpression(node)) {
    collectClassNameStringChunks(node.left, out, symbolBindings, visited);
    collectClassNameStringChunks(node.right, out, symbolBindings, visited);
    return;
  }

  if (ts.isCallExpression(node)) {
    // Handles `` `...`.trim() `` and `['a', 'b'].join(' ')` as well as `cn(...)`
    if (ts.isPropertyAccessExpression(node.expression)) {
      collectClassNameStringChunks(
        node.expression.expression,
        out,
        symbolBindings,
        visited,
      );
    }
    for (const arg of node.arguments) {
      collectClassNameStringChunks(arg, out, symbolBindings, visited);
    }
    return;
  }

  if (ts.isArrayLiteralExpression(node)) {
    for (const el of node.elements) {
      collectClassNameStringChunks(el, out, symbolBindings, visited);
    }
    return;
  }

  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        if (
          ts.isStringLiteral(prop.name) ||
          ts.isNoSubstitutionTemplateLiteral(prop.name)
        ) {
          out.push({ text: prop.name.text, node: prop.name });
        } else if (ts.isComputedPropertyName(prop.name)) {
          collectClassNameStringChunks(
            prop.name.expression,
            out,
            symbolBindings,
            visited,
          );
        }
        collectClassNameStringChunks(
          prop.initializer,
          out,
          symbolBindings,
          visited,
        );
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        collectClassNameStringChunks(prop.name, out, symbolBindings, visited);
      } else if (ts.isSpreadAssignment(prop)) {
        collectClassNameStringChunks(
          prop.expression,
          out,
          symbolBindings,
          visited,
        );
      }
    }
  }
}

const MAX_CLASS_BRANCH_COMBINATIONS = 64;

function combineClassBranches(leftBranches, rightBranches) {
  const result = [];
  for (const left of leftBranches) {
    for (const right of rightBranches) {
      const joined = `${left} ${right}`.trim();
      result.push(joined);
      if (result.length >= MAX_CLASS_BRANCH_COMBINATIONS) {
        return result;
      }
    }
  }
  return result.length > 0 ? result : [''];
}

function collectClassNameBranchStrings(
  node,
  symbolBindings = null,
  visited = new Set(),
) {
  if (!node) return [''];

  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node)
  ) {
    return [node.text];
  }

  if (ts.isJsxExpression(node)) {
    return node.expression
      ? collectClassNameBranchStrings(node.expression, symbolBindings, visited)
      : [''];
  }

  if (ts.isTemplateExpression(node)) {
    let acc = [node.head.text];
    for (const span of node.templateSpans) {
      const exprBranches = collectClassNameBranchStrings(
        span.expression,
        symbolBindings,
        visited,
      );
      acc = combineClassBranches(acc, exprBranches);
      if (span.literal.text) {
        acc = combineClassBranches(acc, [span.literal.text]);
      }
    }
    return acc;
  }

  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  ) {
    return collectClassNameBranchStrings(node.expression, symbolBindings, visited);
  }

  if (ts.isConditionalExpression(node)) {
    const tBranches = collectClassNameBranchStrings(
      node.whenTrue,
      symbolBindings,
      visited,
    );
    const fBranches = collectClassNameBranchStrings(
      node.whenFalse,
      symbolBindings,
      visited,
    );
    return [...tBranches, ...fBranches].slice(0, MAX_CLASS_BRANCH_COMBINATIONS);
  }

  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.PlusToken) {
      return combineClassBranches(
        collectClassNameBranchStrings(node.left, symbolBindings, visited),
        collectClassNameBranchStrings(node.right, symbolBindings, visited),
      );
    }
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
      const rightBranches = collectClassNameBranchStrings(
        node.right,
        symbolBindings,
        visited,
      );
      return [...rightBranches, ''].slice(0, MAX_CLASS_BRANCH_COMBINATIONS);
    }
    if (
      op === ts.SyntaxKind.BarBarToken ||
      op === ts.SyntaxKind.QuestionQuestionToken
    ) {
      const leftBranches = collectClassNameBranchStrings(
        node.left,
        symbolBindings,
        visited,
      );
      const rightBranches = collectClassNameBranchStrings(
        node.right,
        symbolBindings,
        visited,
      );
      return [...leftBranches, ...rightBranches].slice(
        0,
        MAX_CLASS_BRANCH_COMBINATIONS,
      );
    }
    return [''];
  }

  if (ts.isIdentifier(node)) {
    if (symbolBindings) {
      const bound = symbolBindings.get(node.text);
      if (bound && !visited.has(node.text)) {
        visited.add(node.text);
        const out = [];
        for (const expr of bound) {
          out.push(
            ...collectClassNameBranchStrings(expr, symbolBindings, visited),
          );
        }
        visited.delete(node.text);
        return out.length > 0
          ? out.slice(0, MAX_CLASS_BRANCH_COMBINATIONS)
          : [''];
      }
    }
    return [''];
  }

  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if (symbolBindings) {
      const memberKey = getMemberChainKey(node);
      if (memberKey) {
        const bound = symbolBindings.get(memberKey);
        if (bound && !visited.has(memberKey)) {
          visited.add(memberKey);
          const out = [];
          for (const expr of bound) {
            out.push(
              ...collectClassNameBranchStrings(expr, symbolBindings, visited),
            );
          }
          visited.delete(memberKey);
          return out.length > 0
            ? out.slice(0, MAX_CLASS_BRANCH_COMBINATIONS)
            : [''];
        }
      } else if (ts.isElementAccessExpression(node)) {
        const baseKey = getMemberChainKey(node.expression);
        if (baseKey && !visited.has(baseKey)) {
          const bound = symbolBindings.get(baseKey);
          if (bound) {
            visited.add(baseKey);
            const out = [];
            for (const expr of bound) {
              out.push(
                ...collectClassNameBranchStrings(expr, symbolBindings, visited),
              );
            }
            visited.delete(baseKey);
            return out.length > 0
              ? out.slice(0, MAX_CLASS_BRANCH_COMBINATIONS)
              : [''];
          }
        }
      }
    }
    return [''];
  }

  if (ts.isCallExpression(node)) {
    let acc = [''];
    if (ts.isPropertyAccessExpression(node.expression)) {
      acc = collectClassNameBranchStrings(
        node.expression.expression,
        symbolBindings,
        visited,
      );
    }
    for (const arg of node.arguments) {
      acc = combineClassBranches(
        acc,
        collectClassNameBranchStrings(arg, symbolBindings, visited),
      );
    }
    return acc;
  }

  if (ts.isArrayLiteralExpression(node)) {
    let acc = [''];
    for (const el of node.elements) {
      acc = combineClassBranches(
        acc,
        collectClassNameBranchStrings(el, symbolBindings, visited),
      );
    }
    return acc;
  }

  if (ts.isObjectLiteralExpression(node)) {
    const out = [];
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        if (
          ts.isStringLiteral(prop.name) ||
          ts.isNoSubstitutionTemplateLiteral(prop.name)
        ) {
          out.push(prop.name.text);
        }
        out.push(
          ...collectClassNameBranchStrings(
            prop.initializer,
            symbolBindings,
            visited,
          ),
        );
      } else if (ts.isSpreadAssignment(prop)) {
        out.push(
          ...collectClassNameBranchStrings(
            prop.expression,
            symbolBindings,
            visited,
          ),
        );
      }
    }
    return out.length > 0 ? out.slice(0, MAX_CLASS_BRANCH_COMBINATIONS) : [''];
  }

  return [''];
}

function getJsxTagName(tagNameNode, sourceFile) {
  return tagNameNode.getText(sourceFile);
}

function extractReturnJsxBranches(expr, out) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return;

  if (ts.isJsxElement(unwrapped)) {
    out.push({ node: unwrapped, elements: [unwrapped.openingElement] });
    return;
  }
  if (ts.isJsxSelfClosingElement(unwrapped)) {
    out.push({ node: unwrapped, elements: [unwrapped] });
    return;
  }
  if (ts.isJsxFragment(unwrapped)) {
    const elements = [];
    for (const child of unwrapped.children) {
      if (ts.isJsxElement(child)) {
        elements.push(child.openingElement);
      } else if (ts.isJsxSelfClosingElement(child)) {
        elements.push(child);
      }
    }
    if (elements.length > 0) {
      out.push({ node: unwrapped, elements });
    }
    return;
  }
  if (ts.isConditionalExpression(unwrapped)) {
    extractReturnJsxBranches(unwrapped.whenTrue, out);
    extractReturnJsxBranches(unwrapped.whenFalse, out);
  }
}

function unwrapComponentFunction(expr) {
  let current = unwrapExpression(expr);
  while (current && ts.isCallExpression(current)) {
    const callee = unwrapExpression(current.expression);
    const isWrapper =
      (ts.isIdentifier(callee) && COMPONENT_WRAPPERS.has(callee.text)) ||
      (ts.isPropertyAccessExpression(callee) &&
        COMPONENT_WRAPPERS.has(callee.name.text));
    if (!isWrapper || current.arguments.length === 0) {
      break;
    }
    current = unwrapExpression(current.arguments[0]);
  }
  if (
    current &&
    (ts.isArrowFunction(current) || ts.isFunctionExpression(current))
  ) {
    return current;
  }
  return null;
}

function isNumericLiteralValue(node, expected) {
  const unwrapped = unwrapExpression(node);
  if (!unwrapped) return false;
  if (ts.isNumericLiteral(unwrapped)) {
    return Number(unwrapped.text) === expected;
  }
  return false;
}

function isToIsoStringCall(node) {
  const unwrapped = unwrapExpression(node);
  if (!unwrapped || !ts.isCallExpression(unwrapped)) return false;
  const callee = unwrapExpression(unwrapped.expression);
  if (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'toISOString' &&
    unwrapped.arguments.length === 0
  ) {
    return true;
  }
  return false;
}

function isSliceOrSubstringZeroTen(callExpr) {
  const callee = unwrapExpression(callExpr.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  const methodName = callee.name.text;
  if (
    methodName !== 'slice' &&
    methodName !== 'substring' &&
    methodName !== 'substr'
  ) {
    return false;
  }
  if (callExpr.arguments.length !== 2) return false;
  return (
    isNumericLiteralValue(callExpr.arguments[0], 0) &&
    isNumericLiteralValue(callExpr.arguments[1], 10)
  );
}

function isSplitOnT(callExpr) {
  const callee = unwrapExpression(callExpr.expression);
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (callee.name.text !== 'split') return false;
  if (callExpr.arguments.length < 1) return false;
  return getStaticStringValue(callExpr.arguments[0]) === 'T';
}

function isForbiddenEvalOrFunctionCallee(expr, allowEval) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return false;

  const isForbiddenName = (name) =>
    allowEval ? name === 'eval' || name === 'Function' : name === 'Function';

  if (ts.isIdentifier(unwrapped)) {
    return isForbiddenName(unwrapped.text);
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    if (
      unwrapped.name.text === 'call' ||
      unwrapped.name.text === 'apply'
    ) {
      return isForbiddenEvalOrFunctionCallee(unwrapped.expression, allowEval);
    }
    return isForbiddenName(unwrapped.name.text);
  }
  if (ts.isElementAccessExpression(unwrapped)) {
    const key = getStaticStringValue(unwrapped.argumentExpression);
    if (key === 'call' || key === 'apply') {
      return isForbiddenEvalOrFunctionCallee(unwrapped.expression, allowEval);
    }
    return key !== null && isForbiddenName(key);
  }
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.CommaToken
  ) {
    return isForbiddenEvalOrFunctionCallee(unwrapped.right, allowEval);
  }
  return false;
}

function isInnerHtmlTarget(expr) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return false;
  if (
    ts.isPropertyAccessExpression(unwrapped) &&
    unwrapped.name.text === 'innerHTML'
  ) {
    return true;
  }
  if (
    ts.isElementAccessExpression(unwrapped) &&
    getStaticStringValue(unwrapped.argumentExpression) === 'innerHTML'
  ) {
    return true;
  }
  return false;
}

function createViolation(file, line, column, ruleId, message, fix) {
  return { file, line, column, ruleId, message, fix };
}

export function formatViolation(v) {
  return `${v.file}:${v.line}:${v.column} [${v.ruleId}] ${v.message} -> ${v.fix}`;
}

/**
 * Runs AST and static checks (Rules 1-8) against a single source file's text.
 *
 * @param {string} filePath - Repo-relative or absolute path (POSIX or native).
 * @param {string} content - Source file contents.
 * @returns {Array<{file: string, line: number, column: number, ruleId: string, message: string, fix: string}>}
 */
export function lintSourceText(filePath, content) {
  const normalizedPath = toPosixPath(filePath);
  if (isTestFilePath(normalizedPath)) {
    return [];
  }

  const ext = path.extname(normalizedPath).toLowerCase();
  if (!CODE_EXTENSIONS.has(ext)) {
    return [];
  }

  const basename = path.basename(normalizedPath);
  const isSrcFile =
    normalizedPath === 'src' ||
    normalizedPath.startsWith('src/') ||
    normalizedPath.includes('/src/');
  const isFrontendSrcFile =
    normalizedPath.startsWith('src/') ||
    (!normalizedPath.startsWith('apps/') &&
      !normalizedPath.startsWith('packages/') &&
      !normalizedPath.includes('/apps/') &&
      !normalizedPath.includes('/packages/') &&
      isSrcFile);
  const isOverlayScrollAreaFile =
    normalizedPath === 'src/components/ui/OverlayScrollArea.tsx' ||
    normalizedPath.endsWith('/src/components/ui/OverlayScrollArea.tsx');
  const isTopLevelTabView = TOP_LEVEL_TAB_VIEWS.has(basename);

  const sourceFile = ts.createSourceFile(
    normalizedPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(normalizedPath),
  );

  // Pre-pass: index local variable and object property bindings for className resolution (H2)
  const symbolBindings = indexSymbolBindings(sourceFile);

  const violations = [];
  const reportedKeys = new Set();

  function addViolation(ruleId, posOrLineCol, message, fix) {
    const loc =
      typeof posOrLineCol === 'number'
        ? getLineCol(sourceFile, posOrLineCol)
        : posOrLineCol;
    const dedupeKey = `${ruleId}:${loc.line}:${loc.column}:${message}`;
    if (reportedKeys.has(dedupeKey)) return;
    reportedKeys.add(dedupeKey);
    violations.push(
      createViolation(normalizedPath, loc.line, loc.column, ruleId, message, fix),
    );
  }

  // Rule 6: [no-forbidden-punctuation] (U+00B7 middle dot, U+2014 em dash)
  for (let i = 0; i < content.length; i += 1) {
    const code = content.charCodeAt(i);
    if (code === 0x00b7) {
      addViolation(
        'no-forbidden-punctuation',
        getLineColFromOffset(content, i),
        'Forbidden middle dot (U+00B7) found in production code.',
        'Replace U+00B7 with commas, spaces, or parentheses (use \\u00B7 escape in regex sanitizers).',
      );
    } else if (code === 0x2014) {
      addViolation(
        'no-forbidden-punctuation',
        getLineColFromOffset(content, i),
        'Forbidden em dash (U+2014) found in production code.',
        'Replace U+2014 with plain punctuation or commas (use \\u2014 escape in regex sanitizers).',
      );
    }
  }

  // Rule 7a: Forbidden brand references anywhere in production source text
  // (Korean negative lookahead allows normal word 'toast')
  {
    const koRegex = new RegExp(FORBIDDEN_BRAND_KO_REGEX.source, 'g');
    let koMatch = koRegex.exec(content);
    while (koMatch !== null) {
      addViolation(
        'no-forbidden-brand-or-provider',
        getLineColFromOffset(content, koMatch.index),
        'Forbidden third-party brand name reference found in production code.',
        'Remove third-party brand naming and use LiftLog domain wording.',
      );
      koMatch = koRegex.exec(content);
    }

    const enRegex = new RegExp(FORBIDDEN_BRAND_EN_REGEX.source, 'gi');
    let match = enRegex.exec(content);
    while (match !== null) {
      addViolation(
        'no-forbidden-brand-or-provider',
        getLineColFromOffset(content, match.index),
        'Forbidden third-party brand name reference found in production code.',
        'Remove third-party brand naming and use LiftLog domain wording.',
      );
      match = enRegex.exec(content);
    }
  }

  // Track local variables assigned from `.toISOString()` for Rule 4
  const isoStringVars = new Set();

  // Track `<FullHeightPage>` presence for Rule 2
  let fullHeightPageCount = 0;

  function checkClassChunkForRules1And3(chunk) {
    if (!isFrontendSrcFile) return;

    if (!isOverlayScrollAreaFile && RAW_OVERFLOW_CLASS_REGEX.test(chunk.text)) {
      addViolation(
        'ast-overlay-scrollbar',
        chunk.node.getStart(sourceFile),
        'Raw overflow scroll/auto class is forbidden outside OverlayScrollArea.',
        'Wrap scrollable regions with <OverlayScrollArea orientation="vertical|horizontal|both">.',
      );
    }

    if (TRANSITION_ALL_REGEX.test(chunk.text)) {
      addViolation(
        'ast-no-banned-css',
        chunk.node.getStart(sourceFile),
        'Banned CSS utility "transition-all" found in JSX className.',
        'Specify explicit transition properties such as transition-colors, transition-opacity, or transition-transform.',
      );
    }

    if (BORDER_LEFT_REGEX.test(chunk.text)) {
      addViolation(
        'ast-no-banned-css',
        chunk.node.getStart(sourceFile),
        'Banned CSS utility "border-l" / "border-l-*" found in JSX className.',
        'Use card surface contrast, soft background tints, or uniform borders instead of left accent borders.',
      );
    }
  }

  function checkInlineScrollStyle(expr, visited = new Set()) {
    if (!expr || !isFrontendSrcFile || isOverlayScrollAreaFile) return;
    const unwrapped = unwrapExpression(
      ts.isJsxExpression(expr) ? expr.expression : expr,
    );
    if (!unwrapped) return;

    if (ts.isObjectLiteralExpression(unwrapped)) {
      for (const prop of unwrapped.properties) {
        if (ts.isPropertyAssignment(prop)) {
          let propName = null;
          if (ts.isIdentifier(prop.name)) {
            propName = prop.name.text;
          } else if (
            ts.isStringLiteral(prop.name) ||
            ts.isNoSubstitutionTemplateLiteral(prop.name)
          ) {
            propName = prop.name.text;
          } else if (ts.isComputedPropertyName(prop.name)) {
            propName = getStaticStringValue(prop.name.expression);
          }
          if (propName && INLINE_SCROLL_STYLE_PROPS.has(propName)) {
            const chunks = [];
            collectClassNameStringChunks(
              prop.initializer,
              chunks,
              symbolBindings,
            );
            for (const chunk of chunks) {
              if (INLINE_SCROLL_VALUE_REGEX.test(chunk.text)) {
                addViolation(
                  'ast-overlay-scrollbar',
                  prop.getStart(sourceFile),
                  `Inline style "${propName}: ${chunk.text.trim()}" is forbidden outside OverlayScrollArea.`,
                  'Wrap scrollable regions with <OverlayScrollArea orientation="vertical|horizontal|both"> instead of inline overflow styles.',
                );
              }
            }
          }
        } else if (ts.isSpreadAssignment(prop)) {
          checkInlineScrollStyle(prop.expression, visited);
        }
      }
      return;
    }

    if (ts.isConditionalExpression(unwrapped)) {
      checkInlineScrollStyle(unwrapped.whenTrue, visited);
      checkInlineScrollStyle(unwrapped.whenFalse, visited);
      return;
    }

    if (
      ts.isIdentifier(unwrapped) ||
      ts.isPropertyAccessExpression(unwrapped) ||
      ts.isElementAccessExpression(unwrapped)
    ) {
      const key = getMemberChainKey(unwrapped);
      if (key && !visited.has(key)) {
        const bound = symbolBindings.get(key);
        if (bound) {
          visited.add(key);
          for (const boundExpr of bound) {
            checkInlineScrollStyle(boundExpr, visited);
          }
          visited.delete(key);
        }
      }
    }
  }

  function checkRootElementMaxWidth(openingEl) {
    const attrs = openingEl.attributes.properties;
    for (const attr of attrs) {
      if (!ts.isJsxAttribute(attr)) continue;
      const attrName = attr.name.getText(sourceFile);
      if (attrName !== 'className' && attrName !== 'class') continue;
      if (!attr.initializer) continue;
      const branchStrings = collectClassNameBranchStrings(
        attr.initializer,
        symbolBindings,
      );

      for (const combined of branchStrings) {
        if (DESKTOP_NARROW_MAX_WIDTH_REGEX.test(combined)) {
          addViolation(
            'ast-full-height-page',
            attr.getStart(sourceFile),
            'Top-level view root traps desktop width with breakpoint-prefixed narrow max-w-* (lg/xl/2xl:max-w-*).',
            'Remove desktop narrow max-w-* classes so <FullHeightPage> spans the full center column.',
          );
          break;
        }
        if (
          NARROW_MAX_WIDTH_REGEX.test(combined) &&
          !DESKTOP_MAX_WIDTH_NONE_REGEX.test(combined)
        ) {
          addViolation(
            'ast-full-height-page',
            attr.getStart(sourceFile),
            'Top-level view root traps desktop width with narrow max-w-* without lg:max-w-none.',
            'Remove narrow max-w-* from the root or pair it with lg:max-w-none inside <FullHeightPage>.',
          );
          break;
        }
      }
    }
  }

  function checkStringForSecrets(text, node) {
    for (const rule of SECRET_RULES) {
      if (rule.regex.test(text)) {
        addViolation(
          'no-hardcoded-secrets',
          node.getStart(sourceFile),
          `Hardcoded secret pattern (${rule.label}) detected in production code.`,
          'Remove hardcoded credentials immediately and load secrets via runtime user input or secure environment/keychain storage.',
        );
      }
    }
  }

  function checkStringForForbiddenProvider(text, node) {
    if (FORBIDDEN_PROVIDER_REGEX.test(text)) {
      addViolation(
        'no-forbidden-brand-or-provider',
        node.getStart(sourceFile),
        'Company-account CLI provider reference is forbidden in AI_PROVIDERS and UI code.',
        'Allow only personal CLI providers (agy, gemini, codex, custom).',
      );
    }
  }

  function visitNodeForProviderDeclaration(node) {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node)
    ) {
      checkStringForForbiddenProvider(node.text, node);
    } else if (ts.isIdentifier(node) && FORBIDDEN_PROVIDER_REGEX.test(node.text)) {
      checkStringForForbiddenProvider(node.text, node);
    }
    ts.forEachChild(node, visitNodeForProviderDeclaration);
  }

  function visit(node) {
    // Track `const iso = (date.toISOString())` and `iso = date.toISOString()` for Rule 4 (M3)
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isToIsoStringCall(node.initializer)
    ) {
      isoStringVars.add(node.name.text);
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      isToIsoStringCall(node.right)
    ) {
      isoStringVars.add(node.left.text);
    }

    // Rule 7b: AI_PROVIDERS / AiProvider declarations must never include forbidden provider
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      /AI_PROVIDER/i.test(node.name.text) &&
      node.initializer
    ) {
      visitNodeForProviderDeclaration(node.initializer);
    }
    if (
      ts.isTypeAliasDeclaration(node) &&
      /AiProvider/i.test(node.name.text)
    ) {
      visitNodeForProviderDeclaration(node.type);
    }

    // Rule 1 & Rule 3: JSX className / *ClassName attributes (resolving variable/object bindings)
    if (ts.isJsxAttribute(node)) {
      const attrName = node.name.getText(sourceFile);

      // Rule 5: dangerouslySetInnerHTML
      if (attrName === 'dangerouslySetInnerHTML') {
        addViolation(
          'ast-no-unsafe-dom-eval',
          node.getStart(sourceFile),
          'Unsafe JSX attribute "dangerouslySetInnerHTML" is forbidden.',
          'Render structured React elements or plain text instead of raw HTML injection.',
        );
      }

      if (isClassNameAttrName(attrName) && node.initializer) {
        const chunks = [];
        collectClassNameStringChunks(node.initializer, chunks, symbolBindings);
        for (const chunk of chunks) {
          checkClassChunkForRules1And3(chunk);
        }
      }

      if (attrName === 'style' && node.initializer) {
        checkInlineScrollStyle(node.initializer);
      }
    }

    // Rule 1 & Rule 3: class helper calls (`cn(...)`, `clsx(...)`, etc.) in src/
    if (
      isFrontendSrcFile &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      CLASS_HELPER_CALLS.has(node.expression.text)
    ) {
      const chunks = [];
      for (const arg of node.arguments) {
        collectClassNameStringChunks(arg, chunks, symbolBindings);
      }
      for (const chunk of chunks) {
        checkClassChunkForRules1And3(chunk);
      }
    }

    // Rule 1 (broader AST string guard in src/ .ts/.tsx excluding OverlayScrollArea.tsx)
    if (
      isFrontendSrcFile &&
      !isOverlayScrollAreaFile &&
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node))
    ) {
      if (RAW_OVERFLOW_CLASS_REGEX.test(node.text)) {
        addViolation(
          'ast-overlay-scrollbar',
          node.getStart(sourceFile),
          'Raw overflow scroll/auto class is forbidden outside OverlayScrollArea.',
          'Wrap scrollable regions with <OverlayScrollArea orientation="vertical|horizontal|both">.',
        );
      }
    }

    // Rule 2: Track `<FullHeightPage>` usage & check its className
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tagName = getJsxTagName(node.tagName, sourceFile);
      if (tagName === 'FullHeightPage') {
        fullHeightPageCount += 1;
        if (isTopLevelTabView) {
          checkRootElementMaxWidth(node);
        }
      }
    }

    // Rule 4: `*.toISOString().slice/substring(0, 10)` and `*.toISOString().split('T')` (M3)
    if (isFrontendSrcFile && ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      if (
        (isSliceOrSubstringZeroTen(node) || isSplitOnT(node)) &&
        ts.isPropertyAccessExpression(callee)
      ) {
        const target = unwrapExpression(callee.expression);
        const isDirectUtcSlice = isToIsoStringCall(target);
        const isIndirectUtcSlice =
          Boolean(target) &&
          ts.isIdentifier(target) &&
          isoStringVars.has(target.text);

        if (isDirectUtcSlice || isIndirectUtcSlice) {
          addViolation(
            'ast-no-utc-date-slice',
            node.getStart(sourceFile),
            'UTC toISOString() date slicing/splitting causes date drift around KST 00:00-09:00.',
            'Use getLocalTodayIso() or toLocalDateIso() from src/domain/date-utils.ts instead.',
          );
        }
      }
    }

    // Rule 5: `eval(...)`, `(eval)(...)`, `window['eval'](...)`, `Function(...)`, `new Function(...)` (H1)
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      if (isForbiddenEvalOrFunctionCallee(callee, true)) {
        addViolation(
          'ast-no-unsafe-dom-eval',
          node.getStart(sourceFile),
          `Dynamic code execution via ${callee.getText(sourceFile)}(...) is forbidden.`,
          'Replace dynamic evaluation with explicit typed logic or structured parsing.',
        );
      }
    }

    if (ts.isNewExpression(node)) {
      const callee = unwrapExpression(node.expression);
      if (isForbiddenEvalOrFunctionCallee(callee, false)) {
        addViolation(
          'ast-no-unsafe-dom-eval',
          node.getStart(sourceFile),
          `Dynamic code execution via new ${callee.getText(sourceFile)}(...) is forbidden.`,
          'Replace dynamic Function construction with explicit typed logic.',
        );
      }
    }

    // Rule 5: `el.innerHTML = ...` / `el.innerHTML += ...` / `el['innerHTML'] = ...` (L2)
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) &&
      isInnerHtmlTarget(node.left)
    ) {
      addViolation(
        'ast-no-unsafe-dom-eval',
        node.getStart(sourceFile),
        'Direct assignment to "innerHTML" is forbidden.',
        'Use textContent or declarative React JSX instead of raw HTML assignment.',
      );
    }

    // Rule 7b & Rule 8: String/template/JSXText literal checks (ignores regex literals & comments)
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      checkStringForSecrets(node.text, node);
      checkStringForForbiddenProvider(node.text, node);
    }

    // Rule 7b: Unquoted property keys or identifiers like `{ claude_cli: '...' }` or `const claudeCode = ...`
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      FORBIDDEN_PROVIDER_REGEX.test(node.name.text)
    ) {
      checkStringForForbiddenProvider(node.name.text, node.name);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      FORBIDDEN_PROVIDER_REGEX.test(node.name.text)
    ) {
      checkStringForForbiddenProvider(node.name.text, node.name);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  // Rule 2: Enforce `<FullHeightPage>` on every top-level tab view and every JSX return branch (M4)
  if (isTopLevelTabView) {
    if (fullHeightPageCount === 0) {
      addViolation(
        'ast-full-height-page',
        0,
        `Top-level tab view "${basename}" must wrap its layout in <FullHeightPage>.`,
        'Import FullHeightPage from src/components/ui and render it as the root layout shell.',
      );
    }

    const expectedViewName = basename.replace(/\.tsx$/, '');
    const inspectReturnExpression = (exprNode) => {
      const branches = [];
      extractReturnJsxBranches(exprNode, branches);
      for (const branch of branches) {
        let hasFullHeight = false;
        for (const rootEl of branch.elements) {
          const tagName = getJsxTagName(rootEl.tagName, sourceFile);
          if (tagName === 'FullHeightPage') {
            hasFullHeight = true;
          }
          checkRootElementMaxWidth(rootEl);
        }
        if (!hasFullHeight) {
          addViolation(
            'ast-full-height-page',
            branch.node.getStart(sourceFile),
            `Every JSX return branch in top-level view "${expectedViewName}" must render <FullHeightPage>.`,
            'Wrap this return branch in <FullHeightPage header={...}>...</FullHeightPage>.',
          );
        }
      }
    };

    const inspectComponentBody = (bodyNode) => {
      if (!bodyNode) return;
      if (!ts.isBlock(bodyNode)) {
        inspectReturnExpression(bodyNode);
        return;
      }

      const walkBody = (n) => {
        // Do not descend into nested helper functions or inline callbacks
        if (
          n !== bodyNode &&
          (ts.isFunctionDeclaration(n) ||
            ts.isFunctionExpression(n) ||
            ts.isArrowFunction(n))
        ) {
          return;
        }
        if (ts.isReturnStatement(n) && n.expression) {
          inspectReturnExpression(n.expression);
        }
        ts.forEachChild(n, walkBody);
      };
      walkBody(bodyNode);
    };

    for (const stmt of sourceFile.statements) {
      if (
        ts.isFunctionDeclaration(stmt) &&
        (!stmt.name || stmt.name.text === expectedViewName)
      ) {
        inspectComponentBody(stmt.body);
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (
            ts.isIdentifier(decl.name) &&
            decl.name.text === expectedViewName &&
            decl.initializer
          ) {
            const fn = unwrapComponentFunction(decl.initializer);
            if (fn) {
              inspectComponentBody(fn.body);
            }
          }
        }
      } else if (ts.isExportAssignment(stmt) && stmt.expression) {
        const fn = unwrapComponentFunction(stmt.expression);
        if (fn) {
          inspectComponentBody(fn.body);
        }
      }
    }
  }

  return violations;
}

function stripYamlComments(content) {
  return content
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith('#')) return '';
      return line.replace(/\s+#.*$/, '');
    })
    .join('\n');
}

function readResolvedCompilerOptions(absConfigPath, visited = new Set()) {
  const canonical = path.resolve(absConfigPath);
  if (visited.has(canonical)) {
    return { error: `Circular extends detected in ${absConfigPath}`, options: {} };
  }
  visited.add(canonical);

  const parsed = ts.readConfigFile(canonical, (p) => fs.readFileSync(p, 'utf8'));
  if (parsed.error) {
    return {
      error: ts.flattenDiagnosticMessageText(parsed.error.messageText, ' '),
      options: {},
    };
  }

  const config = parsed.config ?? {};
  let inheritedOptions = {};

  if (typeof config.extends === 'string') {
    const extTarget = config.extends.endsWith('.json')
      ? config.extends
      : `${config.extends}.json`;
    const parentPath = path.resolve(path.dirname(canonical), extTarget);
    if (!fs.existsSync(parentPath)) {
      return {
        error: `Extended tsconfig "${config.extends}" not found`,
        options: {},
      };
    }
    const parentResult = readResolvedCompilerOptions(parentPath, visited);
    if (parentResult.error) {
      return parentResult;
    }
    inheritedOptions = parentResult.options;
  }

  return {
    error: null,
    options: {
      ...inheritedOptions,
      ...(config.compilerOptions ?? {}),
    },
  };
}

/**
 * Rule 9: [protected-apk-and-tsconfig]
 * Validates protected release APK workflow contract and strict TypeScript options.
 */
export function lintWorkspaceConfigs(rootDir) {
  const violations = [];

  const workflowRel = '.github/workflows/deploy-and-apk.yml';
  const workflowPath = path.join(rootDir, workflowRel);
  if (!fs.existsSync(workflowPath)) {
    violations.push(
      createViolation(
        workflowRel,
        1,
        1,
        'protected-apk-and-tsconfig',
        'Required CI release workflow file is missing.',
        'Restore .github/workflows/deploy-and-apk.yml with power-hybrid-release.apk release steps.',
      ),
    );
  } else {
    const rawWorkflowText = fs.readFileSync(workflowPath, 'utf8');
    const workflowText = stripYamlComments(rawWorkflowText);
    if (!workflowText.includes('power-hybrid-release.apk')) {
      violations.push(
        createViolation(
          workflowRel,
          1,
          1,
          'protected-apk-and-tsconfig',
          'Protected release APK filename "power-hybrid-release.apk" is missing from workflow.',
          'Keep the release binary named power-hybrid-release.apk to preserve APK/OTA release compatibility.',
        ),
      );
    }
    if (!workflowText.includes('scripts/build-ota-bundle.mjs')) {
      violations.push(
        createViolation(
          workflowRel,
          1,
          1,
          'protected-apk-and-tsconfig',
          'Protected OTA bundle step (scripts/build-ota-bundle.mjs) is missing from workflow.',
          'Keep the Capacitor OTA bundle generation step intact.',
        ),
      );
    }
    const testJobStart = workflowText.indexOf('test-and-typecheck:');
    const buildJobStart = workflowText.indexOf('build-android-apk:');
    const testJobSection =
      testJobStart >= 0
        ? workflowText.slice(
            testJobStart,
            buildJobStart > testJobStart ? buildJobStart : workflowText.length,
          )
        : '';
    if (!testJobSection.includes('npm run lint:harness')) {
      violations.push(
        createViolation(
          workflowRel,
          1,
          1,
          'protected-apk-and-tsconfig',
          'CI test-and-typecheck job must run "npm run lint:harness".',
          'Add a step running "npm run lint:harness" inside the test-and-typecheck job.',
        ),
      );
    }
  }

  for (const relConfig of WORKSPACE_TSCONFIGS) {
    const absConfig = path.join(rootDir, relConfig);
    if (!fs.existsSync(absConfig)) {
      violations.push(
        createViolation(
          relConfig,
          1,
          1,
          'protected-apk-and-tsconfig',
          `Expected TypeScript config "${relConfig}" is missing.`,
          `Restore ${relConfig} with strict: true.`,
        ),
      );
      continue;
    }

    const resolved = readResolvedCompilerOptions(absConfig);
    if (resolved.error) {
      violations.push(
        createViolation(
          relConfig,
          1,
          1,
          'protected-apk-and-tsconfig',
          `Failed to parse ${relConfig}: ${resolved.error}`,
          `Fix JSON syntax or extends in ${relConfig}.`,
        ),
      );
      continue;
    }

    const compilerOptions = resolved.options;
    if (compilerOptions.strict !== true) {
      violations.push(
        createViolation(
          relConfig,
          1,
          1,
          'protected-apk-and-tsconfig',
          `TypeScript strict mode is disabled in ${relConfig}.`,
          'Set "strict": true in compilerOptions.',
        ),
      );
    }
    if (compilerOptions.noFallthroughCasesInSwitch !== true) {
      violations.push(
        createViolation(
          relConfig,
          1,
          1,
          'protected-apk-and-tsconfig',
          `TypeScript "noFallthroughCasesInSwitch" is disabled in ${relConfig}.`,
          'Set "noFallthroughCasesInSwitch": true in compilerOptions.',
        ),
      );
    }
    if (compilerOptions.noUncheckedIndexedAccess !== true) {
      violations.push(
        createViolation(
          relConfig,
          1,
          1,
          'protected-apk-and-tsconfig',
          `TypeScript "noUncheckedIndexedAccess" is disabled in ${relConfig}.`,
          'Set "noUncheckedIndexedAccess": true in compilerOptions.',
        ),
      );
    }
  }

  return violations;
}

function collectProductionFiles(rootDir) {
  const results = [];

  function walk(absDir) {
    if (!fs.existsSync(absDir)) return;
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'test-helpers') {
          continue;
        }
        walk(absPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!CODE_EXTENSIONS.has(ext)) continue;
        const relPath = toPosixPath(path.relative(rootDir, absPath));
        if (isTestFilePath(relPath)) continue;
        results.push({ absPath, relPath });
      }
    }
  }

  for (const relRoot of PRODUCTION_ROOTS) {
    walk(path.join(rootDir, relRoot));
  }

  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

export function runHarnessLint(rootDir) {
  const files = collectProductionFiles(rootDir);
  const violations = [];

  for (const file of files) {
    const content = fs.readFileSync(file.absPath, 'utf8');
    violations.push(...lintSourceText(file.relPath, content));
  }

  violations.push(...lintWorkspaceConfigs(rootDir));

  return {
    filesChecked: files.length,
    violations,
  };
}

function resolveCanonicalPath(targetPath) {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

export function isExecutedAsCli(
  argv1 = process.argv[1],
  metaUrl = import.meta.url,
) {
  if (!argv1) return false;
  return (
    resolveCanonicalPath(fileURLToPath(metaUrl)) === resolveCanonicalPath(argv1)
  );
}

if (isExecutedAsCli()) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { filesChecked, violations } = runHarnessLint(rootDir);

  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(formatViolation(violation));
    }
    console.error(
      `\nHarness lint failed with ${violations.length} violation(s) across ${filesChecked} production files.`,
    );
    process.exit(1);
  }

  console.log(
    `Harness lint passed: 0 violations across ${filesChecked} production files and workspace configs.`,
  );
}
