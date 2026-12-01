/** What a highlighted span of source is; `text` is everything left uncoloured. */
export type CodeTokenKind =
  | 'text'
  | 'key'
  | 'string'
  | 'number'
  | 'keyword'
  | 'comment'
  | 'punctuation'
  | 'tag'
  | 'attribute'
  | 'meta'
  | 'function'
  | 'variable'
  | 'type';

export type CodeToken = { kind: CodeTokenKind; text: string };

/** The languages `tokenizeCode` understands; anything else is one `text` token. */
export const TOKENIZED_LANGUAGES = ['json', 'yaml', 'yml', 'xml', 'html', 'svg', 'sql', 'bash', 'sh', 'shell'] as const;

export function isTokenizedLanguage(language: string): boolean {
  return (TOKENIZED_LANGUAGES as readonly string[]).includes(language.toLowerCase());
}

/**
 * Splits `code` into coloured spans for JSON, YAML, XML/HTML, SQL and shell.
 * Joining the tokens' text always reproduces `code` exactly, so a renderer only
 * has to escape and wrap each one.
 */
export function tokenizeCode(code: string, language: string): CodeToken[] {
  const lang = language.toLowerCase();
  const tokens =
    lang === 'json' ? tokenizeJson(code)
    : lang === 'yaml' || lang === 'yml' ? tokenizeYaml(code)
    : lang === 'xml' || lang === 'html' || lang === 'svg' ? tokenizeXml(code)
    : lang === 'sql' ? tokenizeSql(code)
    : lang === 'bash' || lang === 'sh' || lang === 'shell' ? tokenizeShell(code)
    : [{ kind: 'text' as const, text: code }];
  return merge(tokens);
}

/** Pretty-prints minified (single-line) JSON; anything else, or invalid JSON, is returned unchanged. */
export function formatJson(code: string): string {
  const trimmed = code.trim();
  if (trimmed.includes('\n') || !/^[[{]/.test(trimmed)) return code;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return code;
  }
}

function merge(tokens: CodeToken[]): CodeToken[] {
  const out: CodeToken[] = [];
  for (const token of tokens) {
    if (!token.text) continue;
    const last = out[out.length - 1];
    if (last && last.kind === token.kind) last.text += token.text;
    else out.push({ ...token });
  }
  return out;
}

const JSON_TOKEN = /("(?:[^"\\\n]|\\.)*"?)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])|(\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*(?:\*\/)?)/g;

function tokenizeJson(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let at = 0;
  for (const match of code.matchAll(JSON_TOKEN)) {
    tokens.push({ kind: 'text', text: code.slice(at, match.index) });
    const [text, string, number, keyword, punctuation] = match;
    // A string is a key when the next non-space character is a colon.
    const isKey = string !== undefined && /^\s*:/.test(code.slice(match.index + text.length));
    tokens.push({
      kind: string !== undefined ? (isKey ? 'key' : 'string')
        : number !== undefined ? 'number'
        : keyword !== undefined ? 'keyword'
        : punctuation !== undefined ? 'punctuation'
        : 'comment',
      text,
    });
    at = match.index + text.length;
  }
  tokens.push({ kind: 'text', text: code.slice(at) });
  return tokens;
}

const YAML_SCALAR_KEYWORD = /^(?:true|false|yes|no|on|off|null|~)$/i;
const YAML_NUMBER = /^[-+]?(?:\d[\d_]*(?:\.\d*)?(?:[eE][-+]?\d+)?|\.\d+|0x[\da-fA-F]+|0o[0-7]+|\.inf|\.nan)$/i;

function tokenizeYaml(code: string): CodeToken[] {
  return code.split(/(\r?\n)/).flatMap((line, index): CodeToken[] =>
    index % 2 === 1 ? [{ kind: 'text', text: line }] : tokenizeYamlLine(line),
  );
}

// One line of YAML: indentation, any `- ` sequence markers, an optional
// `key:`, then a value and a trailing comment. Block-scalar bodies are not
// tracked across lines; their lines colour as plain values, which reads fine.
function tokenizeYamlLine(line: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  if (/^(---|\.\.\.)(\s|$)/.test(line)) {
    tokens.push({ kind: 'meta', text: line.slice(0, 3) });
    return [...tokens, ...yamlValue(line.slice(3))];
  }
  const head = /^(\s*)((?:-\s+)*)/.exec(line)!;
  tokens.push({ kind: 'text', text: head[1]! }, { kind: 'punctuation', text: head[2]! });
  let rest = line.slice(head[0].length);
  if (rest.startsWith('#')) return [...tokens, { kind: 'comment', text: rest }];
  const key = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"{[][^:#\s]*(?:\s+[^:#\s]+)*)(\s*)(:)(?=\s|$)/.exec(rest);
  if (key) {
    tokens.push({ kind: 'key', text: key[1]! }, { kind: 'text', text: key[2]! }, { kind: 'punctuation', text: key[3]! });
    rest = rest.slice(key[0].length);
  }
  return [...tokens, ...yamlValue(rest)];
}

function yamlValue(value: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  // A comment starts at a `#` that follows whitespace and sits outside quotes.
  let comment = -1;
  let quote = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(value[i - 1]!))) {
      comment = i;
      break;
    }
  }
  const body = comment === -1 ? value : value.slice(0, comment);
  const lead = /^\s*/.exec(body)![0];
  const afterLead = body.slice(lead.length);
  const trail = afterLead.slice(afterLead.trimEnd().length);
  const scalar = body.slice(lead.length, body.length - trail.length);
  tokens.push({ kind: 'text', text: lead });
  // Anchors, aliases and tags prefix the scalar: `&base`, `*base`, `!!str`.
  const prefix = /^((?:[&*!][^\s]*\s*)*)/.exec(scalar)![0];
  tokens.push({ kind: 'meta', text: prefix });
  const rest = scalar.slice(prefix.length);
  tokens.push({ kind: yamlScalarKind(rest), text: rest });
  tokens.push({ kind: 'text', text: trail });
  if (comment !== -1) tokens.push({ kind: 'comment', text: value.slice(comment) });
  return tokens;
}

function yamlScalarKind(scalar: string): CodeTokenKind {
  if (!scalar) return 'text';
  if (/^[|>][-+]?\d*$/.test(scalar)) return 'meta';
  if (/^[[{]/.test(scalar)) return 'text';
  if (YAML_SCALAR_KEYWORD.test(scalar)) return 'keyword';
  if (YAML_NUMBER.test(scalar)) return 'number';
  return 'string';
}

const XML_MARKUP = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<[?!][\s\S]*?(?:>|$)|<\/?[\w:.-]+(?:"[^"]*"|'[^']*'|[^'">])*>?/g;
const XML_ATTRIBUTE = /([\w:.-]+)(\s*=\s*)?("[^"]*"|'[^']*'|[^\s>"']+)?/g;

function tokenizeXml(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let at = 0;
  for (const match of code.matchAll(XML_MARKUP)) {
    tokens.push({ kind: 'text', text: code.slice(at, match.index) });
    const markup = match[0];
    if (markup.startsWith('<!--')) tokens.push({ kind: 'comment', text: markup });
    else if (markup.startsWith('<![CDATA[')) tokens.push({ kind: 'string', text: markup });
    else if (markup.startsWith('<?') || markup.startsWith('<!')) tokens.push({ kind: 'meta', text: markup });
    else tokens.push(...xmlTag(markup));
    at = match.index + markup.length;
  }
  tokens.push({ kind: 'text', text: code.slice(at) });
  return tokens;
}

function xmlTag(markup: string): CodeToken[] {
  const open = /^<\/?/.exec(markup)![0];
  const name = /^[\w:.-]+/.exec(markup.slice(open.length))![0];
  const close = /\/?>$/.exec(markup)?.[0] ?? '';
  const body = markup.slice(open.length + name.length, markup.length - close.length);
  const tokens: CodeToken[] = [
    { kind: 'punctuation', text: open },
    { kind: 'tag', text: name },
  ];
  let at = 0;
  for (const match of body.matchAll(XML_ATTRIBUTE)) {
    tokens.push({ kind: 'text', text: body.slice(at, match.index) });
    const [text, attribute, equals = '', value = ''] = match;
    tokens.push(
      { kind: 'attribute', text: attribute! },
      { kind: 'punctuation', text: equals },
      { kind: 'string', text: value },
    );
    at = match.index + text.length;
  }
  tokens.push({ kind: 'text', text: body.slice(at) }, { kind: 'punctuation', text: close });
  return tokens;
}

const words = (list: string) => new Set(list.trim().split(/\s+/));

const SQL_KEYWORDS = words(`
  create alter drop truncate select insert update delete merge from where join on using and or not group order by having top
  distinct asc desc limit offset fetch next rows only grant revoke user table view index schema database function procedure proc
  trigger returns return language replace all any some in with recursive as is null like ilike between exists case when then
  else end if begin while break continue try catch throw raiserror print go use set declare values into union intersect except
  left right inner outer full cross apply lateral over partition window range unbounded preceding following current row
  primary foreign key references unique check constraint default identity collate cursor open close deallocate for each after
  before instead of transaction tran commit rollback savepoint output inserted deleted matched nocount off exec execute
  password usage schedule cron true false nulls first last escape returning add`);
const SQL_DATA_TYPES = words(`
  bigint int integer smallint tinyint bit decimal numeric money smallmoney float real double precision date datetime datetime2
  smalldatetime datetimeoffset time timestamp timestamptz interval char varchar nchar nvarchar text ntext binary varbinary
  uniqueidentifier xml json jsonb uuid boolean bool serial bigserial bytea sysname`);
/** Keywords that are also built-in functions when a `(` follows directly: `LEFT(name, 2)`. */
const SQL_CALLABLE_KEYWORDS = words('left right replace');
/** Keywords naming the object that follows, and the colour that name takes. */
const SQL_NAME_INTRODUCERS = new Map<string, CodeTokenKind>([
  ...[...words('from join into update table references merge')].map((word) => [word, 'type'] as const),
  ...[...words('exec execute procedure proc function trigger')].map((word) => [word, 'function'] as const),
]);
/** Keywords allowed between an introducer and its name: `DROP TABLE IF EXISTS t`. */
const SQL_NAME_PREFIXES = words('if not exists only lateral');

// Comment | string (optionally N/E/X/B-prefixed) | quoted or bracketed identifier |
// dollar-quoted body | number | word | punctuation.
// Unterminated strings, comments and dollar bodies run to the end of input.
const SQL_TOKEN = /(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|((?:\b[NnEeXxBb])?'(?:[^']|'')*(?:'|$))|("(?:[^"]|"")*(?:"|$)|\[[A-Za-z_][^\]\[\n]*\])|(\$(\w*)\$[\s\S]*?(?:\$\5\$|$))|(\b0x[\da-fA-F]+\b|\b\d+(?:\.\d+)?(?:[eE][-+]?\d+)?\b)|([A-Za-z_@#][\w$@#]*)|([(),;.]+)/g;

function tokenizeSql(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let at = 0;
  // `name` is the colour of the object name an introducer such as FROM or EXEC
  // expects; `inName` marks that one was just read, so a `.` continues it.
  let name: CodeTokenKind | undefined;
  let inName = false;
  for (const match of code.matchAll(SQL_TOKEN)) {
    const gap = code.slice(at, match.index);
    tokens.push({ kind: 'text', text: gap });
    if (gap.trim()) name = undefined;
    const [text, comment, string, identifier, dollar, , number, word] = match;
    const expecting = inName ? undefined : name;
    const rest = code.slice(match.index + text.length);
    const lower = word?.toLowerCase();
    const kind: CodeTokenKind = comment !== undefined ? 'comment'
      : string !== undefined || dollar !== undefined ? 'string'
      : number !== undefined ? 'number'
      : identifier !== undefined ? expecting ?? 'key'
      : word !== undefined ? sqlWordKind({ word, expecting, member: code[match.index - 1] === '.', call: /^\s*\(/.test(rest), directCall: rest.startsWith('(') })
      : 'punctuation';
    tokens.push({ kind, text });
    at = match.index + text.length;
    if (comment !== undefined) continue;
    if (kind === 'keyword' && SQL_NAME_INTRODUCERS.has(lower!)) [name, inName] = [SQL_NAME_INTRODUCERS.get(lower!), false];
    else if (expecting && (identifier !== undefined || kind === expecting)) inName = true;
    else if (name && inName && text === '.') inName = false;
    else if (!(expecting && lower && SQL_NAME_PREFIXES.has(lower))) [name, inName] = [undefined, false];
  }
  tokens.push({ kind: 'text', text: code.slice(at) });
  return tokens;
}

function sqlWordKind(context: { word: string; expecting: CodeTokenKind | undefined; member: boolean; call: boolean; directCall: boolean }): CodeTokenKind {
  const { word, expecting, member, call, directCall } = context;
  const lower = word.toLowerCase();
  if (word.startsWith('@')) return 'variable';
  if (word.startsWith('#')) return 'type';
  // After a dot a word is a column or object name even when it spells a keyword: `t.key`.
  if (member) return expecting ?? (call ? 'function' : 'text');
  if (expecting && !SQL_NAME_PREFIXES.has(lower) && !SQL_NAME_INTRODUCERS.has(lower)) return expecting;
  if (directCall && SQL_CALLABLE_KEYWORDS.has(lower)) return 'function';
  if (SQL_KEYWORDS.has(lower)) return 'keyword';
  if (SQL_DATA_TYPES.has(lower)) return 'type';
  return call ? 'function' : 'text';
}

/** Commands that run the command after them: `sudo kubectl …`. */
const SHELL_WRAPPERS = words('sudo env xargs nohup time exec watch command');
/** Commands whose first argument is a sub-command: `git commit`, `kubectl apply`. */
const SHELL_SUBCOMMAND_HOSTS = words(`
  git kubectl helm docker podman npm pnpm yarn npx go cargo make task gavel facet brew apt apt-get systemctl gcloud aws az
  terraform kustomize flux`);

// Comment | `$ ` prompt | string | flag | parameter | operator | NAME=value | word.
// A `#` only starts a comment, and a `-` only a flag, at the start of a line or after whitespace.
const SHELL_TOKEN = /((?<![^\s;|&()<>])#[^\n]*)|(^\$ )|("(?:[^"\\]|\\[\s\S])*(?:"|$)|'[^']*(?:'|$))|((?<![^\s])--?[A-Za-z][\w-]*)|(\$\{[^}\n]*\}?|\$(?:[A-Za-z_]\w*|[0-9?#@*!$-]))|(\$\(|\|\||&&|\d{0,2}>>?(?:&\d{1,2})?|[|;&()<])|(?<![\w-])([A-Za-z_]\w*)=("(?:[^"\\]|\\[\s\S])*"|'[^']*'|[^\s;|&()]*)|([\w./~][\w./~-]*)/gm;
/** Operators after which the next word is a new command. */
const SHELL_COMMAND_SEPARATOR = /^(?:\$\(|\|\|?|&&?|;|\()$/;

function tokenizeShell(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  let at = 0;
  // `command`: the next word runs as a command. `host`: the previous word was a
  // command that takes a sub-command.
  let command = true;
  let host = false;
  for (const match of code.matchAll(SHELL_TOKEN)) {
    const gap = code.slice(at, match.index);
    tokens.push({ kind: 'text', text: gap });
    // A newline starts a new command unless a backslash continues the line.
    if (/(?:^|[^\\])\n/.test(gap)) [command, host] = [true, false];
    else if (gap.replace(/\\\n/g, '').trim()) host = false;
    const [text, comment, prompt, string, flag, parameter, operator, name, value, word] = match;
    at = match.index + text.length;
    if (comment !== undefined) tokens.push({ kind: 'comment', text });
    else if (prompt !== undefined) {
      tokens.push({ kind: 'variable', text });
      command = true;
    } else if (name !== undefined) {
      // Only a NAME=value before the command is an assignment; later it is an argument.
      tokens.push(...(command ? [{ kind: 'variable' as const, text: name }, { kind: 'punctuation' as const, text: '=' }, { kind: 'string' as const, text: value! }] : [{ kind: 'text' as const, text }]));
      host = false;
    } else if (word !== undefined) {
      const kind = command ? 'function' : host && /^[a-z][\w-]*$/.test(word) ? 'variable' : 'text';
      tokens.push({ kind, text });
      host = command && SHELL_SUBCOMMAND_HOSTS.has(word);
      command = command && SHELL_WRAPPERS.has(word);
    } else {
      tokens.push({ kind: string !== undefined ? 'string' : flag !== undefined ? 'attribute' : parameter !== undefined ? 'variable' : 'punctuation', text });
      command = operator !== undefined && SHELL_COMMAND_SEPARATOR.test(operator);
      host = false;
    }
  }
  tokens.push({ kind: 'text', text: code.slice(at) });
  return tokens;
}
