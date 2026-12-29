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
  'packages/sync-protocol/tsconfig.json',
];

const RAW_OVERFLOW_CLASS_REGEX =
  /(?:^|[\s"'`])(?:[a-z0-9[\]-]+:)*overflow-(?:x-|y-)?(?:auto|scroll)(?=$|[\s"'`])/;

const TRANSITION_ALL_REGEX =
  /(?:^|[\s"'`])(?:[a-z0-9[\]-]+:)*transition-all(?=$|[\s"'`])/;

const BORDER_LEFT_REGEX =
  /(?:^|[\s"'`])(?:[a-z0-9[\]-]+:)*border-l-[^\s"'`]+/;

const NARROW_MAX_WIDTH_REGEX =
  /(?:^|\s)max-w-(?:md|lg|xl|2xl|3xl)(?=\s|$)/;

const DESKTOP_MAX_WIDTH_NONE_REGEX =
  /(?:^|\s)lg:max-w-none(?=\s|$)/;

const CLASS_HELPER_CALLS = new Set([
  'cn',
  'clsx',
  'classNames',
  'classnames',
  'twMerge',
  'cva',
]);

// Construct forbidden tokens without embedding raw forbidden words directly.
const FORBIDDEN_BRAND_KO = '\uD1A0\uC2A4';
const FORBIDDEN_BRAND_EN_REGEX = new RegExp(`\\b${'to'}${'ss'}\\b`, 'i');
const FORBIDDEN_PROVIDER_REGEX = new RegExp(`\\b${'cl'}${'aude'}\\b`, 'i');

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
    regex: new RegExp(`\\b${'sk'}-[0-9A-Za-z]{20,}`),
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

function collectClassNameStringChunks(node, out) {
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
      collectClassNameStringChunks(node.expression, out);
    }
    return;
  }

  if (ts.isTemplateExpression(node)) {
    if (node.head.text) {
      out.push({ text: node.head.text, node: node.head });
    }
    for (const span of node.templateSpans) {
      collectClassNameStringChunks(span.expression, out);
      if (span.literal.text) {
        out.push({ text: span.literal.text, node: span.literal });
      }
    }
    return;
  }

  if (ts.isParenthesizedExpression(node)) {
    collectClassNameStringChunks(node.expression, out);
    return;
  }

  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    collectClassNameStringChunks(node.expression, out);
    return;
  }

  if (ts.isConditionalExpression(node)) {
    collectClassNameStringChunks(node.whenTrue, out);
    collectClassNameStringChunks(node.whenFalse, out);
    return;
  }

  if (ts.isBinaryExpression(node)) {
    collectClassNameStringChunks(node.left, out);
    collectClassNameStringChunks(node.right, out);
    return;
  }

  if (ts.isCallExpression(node)) {
    // Handles `` `...`.trim() `` and `['a', 'b'].join(' ')` as well as `cn(...)`
    if (ts.isPropertyAccessExpression(node.expression)) {
      collectClassNameStringChunks(node.expression.expression, out);
    }
    for (const arg of node.arguments) {
      collectClassNameStringChunks(arg, out);
    }
    return;
  }

  if (ts.isArrayLiteralExpression(node)) {
    for (const el of node.elements) {
      collectClassNameStringChunks(el, out);
    }
    return;
  }

  if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        if (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)) {
          out.push({ text: prop.name.text, node: prop.name });
        } else if (ts.isComputedPropertyName(prop.name)) {
          collectClassNameStringChunks(prop.name.expression, out);
        }
        collectClassNameStringChunks(prop.initializer, out);
      } else if (ts.isSpreadAssignment(prop)) {
        collectClassNameStringChunks(prop.expression, out);
      }
    }
  }
}

function getJsxTagName(tagNameNode, sourceFile) {
  return tagNameNode.getText(sourceFile);
}

function unwrapExpression(expr) {
  let current = expr;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function extractRootJsxElements(expr, out) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return;

  if (ts.isJsxElement(unwrapped)) {
    out.push(unwrapped.openingElement);
    return;
  }
  if (ts.isJsxSelfClosingElement(unwrapped)) {
    out.push(unwrapped);
    return;
  }
  if (ts.isJsxFragment(unwrapped)) {
    for (const child of unwrapped.children) {
      if (ts.isJsxElement(child)) {
        out.push(child.openingElement);
      } else if (ts.isJsxSelfClosingElement(child)) {
        out.push(child);
      }
    }
    return;
  }
  if (ts.isConditionalExpression(unwrapped)) {
    extractRootJsxElements(unwrapped.whenTrue, out);
    extractRootJsxElements(unwrapped.whenFalse, out);
  }
}

function isExportedNode(node) {
  const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return Boolean(
    modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
  );
}

function isNumericLiteralValue(node, expected) {
  if (!node) return false;
  if (ts.isNumericLiteral(node)) {
    return Number(node.text) === expected;
  }
  return false;
}

function isToIsoStringCall(node) {
  if (!node || !ts.isCallExpression(node)) return false;
  if (
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'toISOString' &&
    node.arguments.length === 0
  ) {
    return true;
  }
  return false;
}

function isSliceOrSubstringZeroTen(callExpr) {
  if (!ts.isPropertyAccessExpression(callExpr.expression)) return false;
  const methodName = callExpr.expression.name.text;
  if (methodName !== 'slice' && methodName !== 'substring') return false;
  if (callExpr.arguments.length !== 2) return false;
  return (
    isNumericLiteralValue(callExpr.arguments[0], 0) &&
    isNumericLiteralValue(callExpr.arguments[1], 10)
  );
}

function isIndirectEvalCallee(expr) {
  const unwrapped = unwrapExpression(expr);
  if (!unwrapped) return false;
  if (
    ts.isBinaryExpression(unwrapped) &&
    unwrapped.operatorToken.kind === ts.SyntaxKind.CommaToken &&
    ts.isIdentifier(unwrapped.right) &&
    unwrapped.right.text === 'eval'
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
  const isOverlayScrollAreaFile = basename === 'OverlayScrollArea.tsx';
  const isTopLevelTabView = TOP_LEVEL_TAB_VIEWS.has(basename);

  const sourceFile = ts.createSourceFile(
    normalizedPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(normalizedPath),
  );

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
  {
    let idx = content.indexOf(FORBIDDEN_BRAND_KO);
    while (idx !== -1) {
      addViolation(
        'no-forbidden-brand-or-provider',
        getLineColFromOffset(content, idx),
        'Forbidden third-party brand name reference found in production code.',
        'Remove third-party brand naming and use LiftLog domain wording.',
      );
      idx = content.indexOf(FORBIDDEN_BRAND_KO, idx + FORBIDDEN_BRAND_KO.length);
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
        'Banned CSS utility "border-l-*" found in JSX className.',
        'Use card surface contrast, soft background tints, or uniform borders instead of left accent borders.',
      );
    }
  }

  function checkRootElementMaxWidth(openingEl) {
    const attrs = openingEl.attributes.properties;
    for (const attr of attrs) {
      if (!ts.isJsxAttribute(attr)) continue;
      const attrName = attr.name.getText(sourceFile);
      if (attrName !== 'className' && attrName !== 'class') continue;
      if (!attr.initializer) continue;
      const chunks = [];
      collectClassNameStringChunks(attr.initializer, chunks);
      const combined = chunks.map((c) => c.text).join(' ');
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
    // Track `const iso = date.toISOString()` for Rule 4
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isToIsoStringCall(node.initializer)
    ) {
      isoStringVars.add(node.name.text);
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

    // Rule 1 & Rule 3: JSX className / *ClassName attributes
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
        collectClassNameStringChunks(node.initializer, chunks);
        for (const chunk of chunks) {
          checkClassChunkForRules1And3(chunk);
        }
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
        collectClassNameStringChunks(arg, chunks);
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

    // Rule 4: `*.toISOString().slice(0, 10)` / `*.toISOString().substring(0, 10)`
    if (isFrontendSrcFile && ts.isCallExpression(node)) {
      if (isSliceOrSubstringZeroTen(node) && ts.isPropertyAccessExpression(node.expression)) {
        const target = unwrapExpression(node.expression.expression);
        const isDirectUtcSlice = isToIsoStringCall(target);
        const isIndirectUtcSlice =
          Boolean(target) &&
          ts.isIdentifier(target) &&
          isoStringVars.has(target.text);

        if (isDirectUtcSlice || isIndirectUtcSlice) {
          addViolation(
            'ast-no-utc-date-slice',
            node.getStart(sourceFile),
            'UTC toISOString().slice/substring(0, 10) causes date drift around KST 00:00-09:00.',
            'Use getLocalTodayIso() or toLocalDateIso() from src/domain/date-utils.ts instead.',
          );
        }
      }
    }

    // Rule 5: `eval(...)`, `window.eval(...)`, `(0, eval)(...)`, `Function(...)`, `new Function(...)`
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        (ts.isIdentifier(callee) && (callee.text === 'eval' || callee.text === 'Function')) ||
        (ts.isPropertyAccessExpression(callee) &&
          (callee.name.text === 'eval' || callee.name.text === 'Function')) ||
        isIndirectEvalCallee(callee)
      ) {
        addViolation(
          'ast-no-unsafe-dom-eval',
          node.getStart(sourceFile),
          `Dynamic code execution via ${callee.getText(sourceFile)}(...) is forbidden.`,
          'Replace dynamic evaluation with explicit typed logic or structured parsing.',
        );
      }
    }

    if (ts.isNewExpression(node)) {
      const callee = node.expression;
      if (
        (ts.isIdentifier(callee) && callee.text === 'Function') ||
        (ts.isPropertyAccessExpression(callee) && callee.name.text === 'Function')
      ) {
        addViolation(
          'ast-no-unsafe-dom-eval',
          node.getStart(sourceFile),
          'Dynamic code execution via new Function(...) is forbidden.',
          'Replace dynamic Function construction with explicit typed logic.',
        );
      }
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

    // Rule 7b: Unquoted property keys like `{ claude: '...' }`
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      FORBIDDEN_PROVIDER_REGEX.test(node.name.text)
    ) {
      checkStringForForbiddenProvider(node.name.text, node.name);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  // Rule 2: Enforce `<FullHeightPage>` on every top-level tab view and every JSX return branch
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
    const inspectComponentBody = (bodyNode) => {
      if (!bodyNode) return;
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
          const roots = [];
          extractRootJsxElements(n.expression, roots);
          if (roots.length > 0) {
            let hasFullHeight = false;
            for (const rootEl of roots) {
              const tagName = getJsxTagName(rootEl.tagName, sourceFile);
              if (tagName === 'FullHeightPage') {
                hasFullHeight = true;
              }
              checkRootElementMaxWidth(rootEl);
            }
            if (!hasFullHeight) {
              addViolation(
                'ast-full-height-page',
                n.getStart(sourceFile),
                `Every JSX return branch in top-level view "${expectedViewName}" must render <FullHeightPage>.`,
                'Wrap this return branch in <FullHeightPage header={...}>...</FullHeightPage>.',
              );
            }
          }
        }
        ts.forEachChild(n, walkBody);
      };
      walkBody(bodyNode);
    };

    for (const stmt of sourceFile.statements) {
      if (
        ts.isFunctionDeclaration(stmt) &&
        isExportedNode(stmt) &&
        (!stmt.name || stmt.name.text === expectedViewName)
      ) {
        inspectComponentBody(stmt.body);
      } else if (ts.isVariableStatement(stmt) && isExportedNode(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (
            ts.isIdentifier(decl.name) &&
            decl.name.text === expectedViewName &&
            decl.initializer &&
            (ts.isArrowFunction(decl.initializer) ||
              ts.isFunctionExpression(decl.initializer))
          ) {
            if (ts.isBlock(decl.initializer.body)) {
              inspectComponentBody(decl.initializer.body);
            } else {
              const roots = [];
              extractRootJsxElements(decl.initializer.body, roots);
              if (roots.length > 0) {
                let hasFullHeight = false;
                for (const rootEl of roots) {
                  if (getJsxTagName(rootEl.tagName, sourceFile) === 'FullHeightPage') {
                    hasFullHeight = true;
                  }
                  checkRootElementMaxWidth(rootEl);
                }
                if (!hasFullHeight) {
                  addViolation(
                    'ast-full-height-page',
                    decl.initializer.body.getStart(sourceFile),
                    `Top-level view "${expectedViewName}" must render <FullHeightPage>.`,
                    'Wrap the returned layout in <FullHeightPage header={...}>...</FullHeightPage>.',
                  );
                }
              }
            }
          }
        }
      }
    }
  }

  return violations;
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
    const workflowText = fs.readFileSync(workflowPath, 'utf8');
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

    const parsed = ts.readConfigFile(absConfig, (p) => fs.readFileSync(p, 'utf8'));
    if (parsed.error) {
      violations.push(
        createViolation(
          relConfig,
          1,
          1,
          'protected-apk-and-tsconfig',
          `Failed to parse ${relConfig}: ${ts.flattenDiagnosticMessageText(parsed.error.messageText, ' ')}`,
          `Fix JSON syntax in ${relConfig}.`,
        ),
      );
      continue;
    }

    const compilerOptions = parsed.config?.compilerOptions ?? {};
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

function isExecutedAsCli() {
  if (!process.argv[1]) return false;
  const selfPath = path.resolve(fileURLToPath(import.meta.url));
  const invokedPath = path.resolve(process.argv[1]);
  return selfPath === invokedPath;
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
