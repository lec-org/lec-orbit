// AUTO-GENERATED from 24707b1:src/shared/mailBatchParser.ts by scripts/materialize-legacy.mjs
// 固定旧实现依赖（legacy oracle）；拆分验收通过后请删除本文件。
/**
 * 招新批量发信名单解析器：
 * - 支持直接从 Excel / 飞书多维表格 / CSV 粘贴的文本（Tab、英文逗号、中文逗号分隔）；
 * - 若首行为表头（如 `邮箱,姓名,录取方向,报到时间,引路学长`），自动按模板变量 `key` 或中文 `label`
 *   把任意多列动态映射到 `mappedVars`，无需死记第 3 / 4 列；
 * - 若无表头，自动兼容「邮箱,姓名[,extra1][,extra2]」与「姓名,邮箱」顺序，并逐行校验邮箱格式与重复项。
 */

/** 代表收件人姓名的标准模板变量键，与 mailTemplates.ts 保持单一事实来源。 */
export const RECIPIENT_NAME_VAR_KEYS = new Set(['candidateName', 'recipientName']);

export type BatchMappingMode = 'header' | 'positional';

export interface BatchTemplateVariableHint {
  key: string;
  label: string;
  batchColumn?: 'extra1' | 'extra2';
}

export interface ParsedBatchRecipient {
  lineNumber: number;
  email: string;
  name: string;
  /** 第三列可选字段（仅无表头位置映射模式下填充，避免表头映射模式发生串列污染）。 */
  extra1: string;
  /** 第四列可选字段（仅无表头位置映射模式下填充，避免表头映射模式发生串列污染）。 */
  extra2: string;
  /** 当前行采用的列映射模式：header=表头动态映射（禁止位置回退）；positional=无表头位置映射。 */
  mappingMode: BatchMappingMode;
  /** 按表头名称或位置规则解析出的「模板变量 key → 该行值」映射，用于个性化覆写。 */
  mappedVars: Record<string, string>;
  error?: string;
  isDuplicate?: boolean;
}

export interface BatchRecipientParseResult {
  rows: ParsedBatchRecipient[];
  validRows: ParsedBatchRecipient[];
  invalidCount: number;
  duplicateCount: number;
  skippedHeader: boolean;
  /** 整批名单采用的映射模式：header=命中表头变量列；positional=按固定位置列解析。 */
  mappingMode: BatchMappingMode;
  /** 被成功匹配到模板变量的动态列清单（用于在预览表头展示）。 */
  matchedColumns: Array<{ colIndex: number; header: string; varKey: string; varLabel: string }>;
}

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const EMAIL_HEADER_KEYS = new Set(['email', 'mail', 'toemail', '邮箱', '收件人邮箱', '电子邮箱']);
const NAME_HEADER_KEYS = new Set([
  'name',
  'toname',
  'candidatename',
  'recipientname',
  '姓名',
  '收件人',
  '收件人姓名',
  '收件人称呼',
  '候选人',
  '候选人姓名',
  '同学',
]);

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;

function cleanCellText(value: string): string {
  return value.replace(ZERO_WIDTH_RE, '').replace(/\u00A0/g, ' ').trim();
}

function normalizeToken(value: string): string {
  return cleanCellText(value)
    .toLowerCase()
    .replace(/[\s*()（）【】[\]：:]+/g, '');
}

/** 支持 Tab 与含双引号转义的 CSV 行切分（例如 `"张三, 24级",student@qq.com`）。 */
function splitLine(line: string): string[] {
  const cleaned = line.replace(ZERO_WIDTH_RE, '');
  if (cleaned.includes('\t')) {
    return cleaned.split('\t').map((cell) => cleanCellText(cell));
  }
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' && current.trim() === '') {
      inQuotes = true;
      current = '';
      continue;
    }
    if (ch === ',' || ch === '，') {
      cells.push(cleanCellText(current));
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(cleanCellText(current));
  return cells;
}

function matchVariableByHeader(
  header: string,
  variables: readonly BatchTemplateVariableHint[],
): BatchTemplateVariableHint | null {
  const norm = normalizeToken(header);
  if (!norm) return null;

  // 1. 精确匹配 key 或中文 label
  for (const v of variables) {
    if (normalizeToken(v.key) === norm || normalizeToken(v.label) === norm) {
      return v;
    }
  }
  // 2. 宽松包含匹配（如表头写「方向」匹配「录取方向」，写「报到时间」匹配「报到时间」）
  for (const v of variables) {
    const labelNorm = normalizeToken(v.label);
    if (norm.length >= 2 && (labelNorm.includes(norm) || norm.includes(labelNorm))) {
      return v;
    }
  }
  return null;
}

function detectHeaderMapping(
  cells: string[],
  variables: readonly BatchTemplateVariableHint[],
): {
  isHeader: boolean;
  emailCol: number;
  nameCol: number;
  matchedColumns: Array<{ colIndex: number; header: string; varKey: string; varLabel: string }>;
} {
  // 只要首行包含合法邮箱就一定不是表头
  if (cells.some((c) => BASIC_EMAIL_RE.test(c))) {
    return { isHeader: false, emailCol: -1, nameCol: -1, matchedColumns: [] };
  }

  let emailCol = -1;
  let nameCol = -1;
  const matchedColumns: Array<{ colIndex: number; header: string; varKey: string; varLabel: string }> =
    [];

  const seenVarKeys = new Set<string>();
  cells.forEach((rawHeader, idx) => {
    const norm = normalizeToken(rawHeader);
    if (!norm) return;
    if (emailCol < 0 && EMAIL_HEADER_KEYS.has(norm)) {
      emailCol = idx;
      return;
    }
    if (nameCol < 0 && NAME_HEADER_KEYS.has(norm)) {
      nameCol = idx;
      return;
    }
    const matchedVar = matchVariableByHeader(rawHeader, variables);
    if (matchedVar) {
      // 若表头命中模板声明的收件人姓名变量（如 studio-notice 的「收件人称呼（选填）」或自定义姓名标签），
      // 直接将其识别为姓名列，不再仅塞入 matchedColumns 而导致 row.name 为空。
      if (RECIPIENT_NAME_VAR_KEYS.has(matchedVar.key)) {
        if (nameCol < 0) {
          nameCol = idx;
        }
        return;
      }
      if (!seenVarKeys.has(matchedVar.key)) {
        seenVarKeys.add(matchedVar.key);
        matchedColumns.push({
          colIndex: idx,
          header: cleanCellText(rawHeader),
          varKey: matchedVar.key,
          varLabel: matchedVar.label,
        });
      }
    }
  });

  const isHeader = emailCol >= 0 || nameCol >= 0 || matchedColumns.length > 0;
  return { isHeader, emailCol, nameCol, matchedColumns };
}

export function parseMailBatchRecipients(
  rawText: string,
  templateVariables: readonly BatchTemplateVariableHint[] = [],
  options?: { requireName?: boolean },
): BatchRecipientParseResult {
  const requireName = options?.requireName ?? true;
  const lines = rawText.split(/\r?\n/);
  const rows: ParsedBatchRecipient[] = [];
  const validRows: ParsedBatchRecipient[] = [];
  const seenEmails = new Set<string>();

  let invalidCount = 0;
  let duplicateCount = 0;
  let skippedHeader = false;
  let checkedFirstNonEmpty = false;
  let headerEmailCol = -1;
  let headerNameCol = -1;
  let matchedColumns: Array<{ colIndex: number; header: string; varKey: string; varLabel: string }> =
    [];

  const extra1Var = templateVariables.find((v) => v.batchColumn === 'extra1');
  const extra2Var = templateVariables.find((v) => v.batchColumn === 'extra2');

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    const cells = splitLine(rawLine);
    if (!checkedFirstNonEmpty) {
      checkedFirstNonEmpty = true;
      const headerDetection = detectHeaderMapping(cells, templateVariables);
      if (headerDetection.isHeader) {
        skippedHeader = true;
        headerEmailCol = headerDetection.emailCol;
        headerNameCol = headerDetection.nameCol;
        matchedColumns = headerDetection.matchedColumns;
        continue;
      }
    }

    let email = '';
    let name = '';
    let extra1 = '';
    let extra2 = '';

    const isHeaderMapped = skippedHeader && matchedColumns.length > 0;
    const mappingMode: BatchMappingMode = isHeaderMapped ? 'header' : 'positional';

    if (skippedHeader && (headerEmailCol >= 0 || headerNameCol >= 0)) {
      email = headerEmailCol >= 0 ? (cells[headerEmailCol] ?? '') : '';
      name = headerNameCol >= 0 ? (cells[headerNameCol] ?? '') : '';
      // 兼容少数行把「姓名」和「邮箱」列写反的情况
      if (!BASIC_EMAIL_RE.test(email) && BASIC_EMAIL_RE.test(name)) {
        [email, name] = [name, email];
      } else if (!email) {
        const autoEmailIdx = cells.findIndex((c) => BASIC_EMAIL_RE.test(c));
        if (autoEmailIdx >= 0) email = cells[autoEmailIdx];
      }
      // 仅在未命中动态表头变量列时才按前两列填充 extra1/extra2（保持无变量提示时的向后兼容）；
      // 一旦进入表头动态映射模式，禁止塞入 extra1/extra2，杜绝未含列或留空列被前两列串列污染。
      if (!isHeaderMapped) {
        const extraCells = cells.filter((_, idx) => idx !== headerEmailCol && idx !== headerNameCol);
        extra1 = extraCells[0] ?? '';
        extra2 = extraCells[1] ?? '';
      }
    } else {
      // 无表头模式：自动兼容「邮箱,姓名」与「姓名,邮箱」两种顺序
      const first = cells[0] ?? '';
      const second = cells[1] ?? '';
      if (BASIC_EMAIL_RE.test(first)) {
        email = first;
        name = second;
      } else if (BASIC_EMAIL_RE.test(second)) {
        name = first;
        email = second;
      } else {
        email = first;
        name = second;
      }
      if (!isHeaderMapped) {
        extra1 = cells[2] ?? '';
        extra2 = cells[3] ?? '';
      }
    }

    const mappedVars: Record<string, string> = {};
    if (isHeaderMapped) {
      for (const col of matchedColumns) {
        const cellVal = (cells[col.colIndex] ?? '').trim();
        if (cellVal) {
          mappedVars[col.varKey] = cellVal;
        }
      }
    } else {
      if (extra1Var && extra1.trim()) {
        mappedVars[extra1Var.key] = extra1.trim();
      }
      if (extra2Var && extra2.trim()) {
        mappedVars[extra2Var.key] = extra2.trim();
      }
    }

    const normalizedEmail = email.trim().toLowerCase();
    const trimmedName = name.trim();
    const record: ParsedBatchRecipient = {
      lineNumber: i + 1,
      email: normalizedEmail,
      name: trimmedName,
      extra1: extra1.trim(),
      extra2: extra2.trim(),
      mappingMode,
      mappedVars,
    };

    if (!BASIC_EMAIL_RE.test(normalizedEmail)) {
      record.error = '邮箱格式无效';
      invalidCount += 1;
    } else if (requireName && !trimmedName) {
      record.error = '缺少收件人姓名';
      invalidCount += 1;
    } else if (seenEmails.has(normalizedEmail)) {
      record.isDuplicate = true;
      record.error = '列表内重复邮箱（将自动忽略）';
      duplicateCount += 1;
    } else {
      seenEmails.add(normalizedEmail);
      validRows.push(record);
    }

    rows.push(record);
  }

  return {
    rows,
    validRows,
    invalidCount,
    duplicateCount,
    skippedHeader,
    mappingMode: skippedHeader && matchedColumns.length > 0 ? 'header' : 'positional',
    matchedColumns,
  };
}
