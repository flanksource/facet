import { describe, expect, it } from 'vitest';
import { formatJson, tokenizeCode, type CodeToken } from './code-tokens';

const kinds = (tokens: CodeToken[]) => tokens.filter((token) => token.kind !== 'text').map((token) => [token.kind, token.text]);

describe('tokenizeCode', () => {
  it.each([
    ['json', '{\n  "name": "api", // note\n  "replicas": 3,\n  "tls": [true, null]\n}'],
    ['yaml', 'apiVersion: v1 # comment\nspec:\n  - name: "web"\n    url: http://x:80\n'],
    ['xml', '<?xml version="1.0"?>\n<!-- c -->\n<a b="1" c=\'2\'><![CDATA[x]]>text</a>'],
  ])('reproduces the %s source exactly when its tokens are joined', (language, source) => {
    expect(tokenizeCode(source, language).map((token) => token.text).join('')).toBe(source);
  });

  it('tells JSON keys from string values', () => {
    expect(kinds(tokenizeCode('{"name": "api", "replicas": 3, "tls": true, "x": null}', 'json'))).toEqual([
      ['punctuation', '{'], ['key', '"name"'], ['punctuation', ':'], ['string', '"api"'], ['punctuation', ','],
      ['key', '"replicas"'], ['punctuation', ':'], ['number', '3'], ['punctuation', ','],
      ['key', '"tls"'], ['punctuation', ':'], ['keyword', 'true'], ['punctuation', ','],
      ['key', '"x"'], ['punctuation', ':'], ['keyword', 'null'], ['punctuation', '}'],
    ]);
  });

  it.each([
    ['a key, a plain value and a trailing comment', 'image: nginx:1.25 # pinned', [['key', 'image'], ['punctuation', ':'], ['string', 'nginx:1.25'], ['comment', '# pinned']]],
    ['a sequence item holding a key', '  - port: 8080', [['punctuation', '- '], ['key', 'port'], ['punctuation', ':'], ['number', '8080']]],
    ['a URL list item, which has no key', '- http://example.com', [['punctuation', '- '], ['string', 'http://example.com']]],
    ['a # inside quotes, which is not a comment', 'tag: "a # b"', [['key', 'tag'], ['punctuation', ':'], ['string', '"a # b"']]],
    ['an anchor before its value', 'base: &base yes', [['key', 'base'], ['punctuation', ':'], ['meta', '&base '], ['keyword', 'yes']]],
    ['a block scalar indicator', 'script: |-', [['key', 'script'], ['punctuation', ':'], ['meta', '|-']]],
    ['a document marker', '---', [['meta', '---']]],
  ])('colours YAML %s', (_case, line, expected) => {
    expect(kinds(tokenizeCode(line, 'yaml'))).toEqual(expected);
  });

  it('colours XML tags, attributes, values, comments and declarations', () => {
    expect(kinds(tokenizeCode('<?xml version="1.0"?><!-- c --><item id="1" enabled/>', 'xml'))).toEqual([
      ['meta', '<?xml version="1.0"?>'], ['comment', '<!-- c -->'],
      ['punctuation', '<'], ['tag', 'item'], ['attribute', 'id'], ['punctuation', '='], ['string', '"1"'],
      ['attribute', 'enabled'], ['punctuation', '/>'],
    ]);
  });

  it('colours a SQL select with a function call and a trailing line comment', () => {
    expect(kinds(tokenizeCode('SELECT dbo.get_country() AS CountryToken -- ZIM ,', 'sql'))).toEqual([
      ['keyword', 'SELECT'], ['punctuation', '.'], ['function', 'get_country'], ['punctuation', '()'],
      ['keyword', 'AS'], ['comment', '-- ZIM ,'],
    ]);
  });

  it('colours a multi-line T-SQL IF block', () => {
    const source = "IF dbo.get_country_ordinal() = 'MW'\nBEGIN\n  -- comment\nEND";
    expect(kinds(tokenizeCode(source, 'sql'))).toEqual([
      ['keyword', 'IF'], ['punctuation', '.'], ['function', 'get_country_ordinal'], ['punctuation', '()'],
      ['string', "'MW'"], ['keyword', 'BEGIN'], ['comment', '-- comment'], ['keyword', 'END'],
    ]);
  });

  it.each([
    ['an escaped quote inside a string', "'it''s' x", [['string', "'it''s'"]]],
    ['a block comment spanning lines', 'a /* one\ntwo */ b', [['comment', '/* one\ntwo */']]],
    ['a dollar-quoted body', 'AS $fn$ SELECT 1; $fn$ ;', [['keyword', 'AS'], ['string', '$fn$ SELECT 1; $fn$'], ['punctuation', ';']]],
    ['a quoted identifier', 'SELECT "Order" FROM t', [['keyword', 'SELECT'], ['key', '"Order"'], ['keyword', 'FROM'], ['type', 't']]],
    ['a number and lower-case keywords', 'select 42, 1.5 from t', [['keyword', 'select'], ['number', '42'], ['punctuation', ','], ['number', '1.5'], ['keyword', 'from'], ['type', 't']]],
    ['a keyword before a paren staying a keyword', 'x IN (1)', [['keyword', 'IN'], ['punctuation', '('], ['number', '1'], ['punctuation', ')']]],
    ['a schema-qualified table, but not its alias', "SELECT a FROM dbo.AsEnv e WHERE EnvKey = 'current'", [
      ['keyword', 'SELECT'], ['keyword', 'FROM'], ['type', 'dbo'], ['punctuation', '.'], ['type', 'AsEnv'], ['keyword', 'WHERE'], ['string', "'current'"],
    ]],
    ['bracketed table names after INSERT INTO', 'INSERT INTO [dbo].[AsEnv] (a) VALUES (1)', [
      ['keyword', 'INSERT'], ['keyword', 'INTO'], ['type', '[dbo]'], ['punctuation', '.'], ['type', '[AsEnv]'],
      ['punctuation', '('], ['punctuation', ')'], ['keyword', 'VALUES'], ['punctuation', '('], ['number', '1'], ['punctuation', ')'],
    ]],
    ['a table name after DROP TABLE IF EXISTS', 'DROP TABLE IF EXISTS t', [['keyword', 'DROP'], ['keyword', 'TABLE'], ['keyword', 'IF'], ['keyword', 'EXISTS'], ['type', 't']]],
    ['columns named like keywords after a dot', 'SELECT t.key, t.user FROM x t', [
      ['keyword', 'SELECT'], ['punctuation', '.'], ['punctuation', ','], ['punctuation', '.'], ['keyword', 'FROM'], ['type', 'x'],
    ]],
    ['variables, temp tables and data types', 'DECLARE @n NVARCHAR(50) = N\'Malawi\'; SELECT @@ROWCOUNT INTO #tmp', [
      ['keyword', 'DECLARE'], ['variable', '@n'], ['type', 'NVARCHAR'], ['punctuation', '('], ['number', '50'], ['punctuation', ')'],
      ['string', "N'Malawi'"], ['punctuation', ';'], ['keyword', 'SELECT'], ['variable', '@@ROWCOUNT'], ['keyword', 'INTO'], ['type', '#tmp'],
    ]],
    ['LEFT as a function and as a join', 'SELECT LEFT(a, 2) FROM x LEFT JOIN y', [
      ['keyword', 'SELECT'], ['function', 'LEFT'], ['punctuation', '('], ['punctuation', ','], ['number', '2'], ['punctuation', ')'],
      ['keyword', 'FROM'], ['type', 'x'], ['keyword', 'LEFT'], ['keyword', 'JOIN'], ['type', 'y'],
    ]],
    ['a procedure name after EXEC', 'EXEC dbo.usp_seed @force = 1', [
      ['keyword', 'EXEC'], ['function', 'dbo'], ['punctuation', '.'], ['function', 'usp_seed'], ['variable', '@force'], ['number', '1'],
    ]],
    ['T-SQL control keywords', 'SET NOCOUNT ON; BEGIN TRY GO END TRY', [
      ['keyword', 'SET'], ['keyword', 'NOCOUNT'], ['keyword', 'ON'], ['punctuation', ';'], ['keyword', 'BEGIN'], ['keyword', 'TRY'], ['keyword', 'GO'], ['keyword', 'END'], ['keyword', 'TRY'],
    ]],
    ['a hex literal', 'SELECT 0x1F', [['keyword', 'SELECT'], ['number', '0x1F']]],
  ])('colours SQL %s', (_case, source, expected) => {
    expect(kinds(tokenizeCode(source, 'sql'))).toEqual(expected);
  });

  it('colours bash prompts, commands, sub-commands, flags and strings', () => {
    expect(kinds(tokenizeCode('$ kubectl apply --dry-run=client -f "a b" # note', 'bash'))).toEqual([
      ['variable', '$ '], ['function', 'kubectl'], ['variable', 'apply'], ['attribute', '--dry-run'],
      ['attribute', '-f'], ['string', '"a b"'], ['comment', '# note'],
    ]);
  });

  it.each([
    ['a full-line comment', '# helm install', [['comment', '# helm install']]],
    ['a single-quoted string with a # inside', "echo 'a # b'", [['function', 'echo'], ['string', "'a # b'"]]],
    ['a # inside a word, which is not a comment', 'echo a#b', [['function', 'echo']]],
    ['a comment right after an operator, so its apostrophe cannot swallow the next command', "echo ok;# don't run this\nkubectl get pods", [
      ['function', 'echo'], ['punctuation', ';'], ['comment', "# don't run this"], ['function', 'kubectl'], ['variable', 'get'],
    ]],
    ['a negative number, which is not a flag', 'git reset -1', [['function', 'git'], ['variable', 'reset']]],
    ['any command in command position, but not its arguments', 'tee build', [['function', 'tee']]],
    ['commands after pipes and &&, variables and redirections', 'FOO=1 make build | tee out.log && echo "$HOME" ${X} $1 2>&1', [
      ['variable', 'FOO'], ['punctuation', '='], ['string', '1'], ['function', 'make'], ['variable', 'build'], ['punctuation', '|'], ['function', 'tee'],
      ['punctuation', '&&'], ['function', 'echo'], ['string', '"$HOME"'], ['variable', '${X}'], ['variable', '$1'], ['punctuation', '2>&1'],
    ]],
    ['a command substitution and a wrapper command', 'sudo kubectl get $(cat ns)', [
      ['function', 'sudo'], ['function', 'kubectl'], ['variable', 'get'], ['punctuation', '$('], ['function', 'cat'], ['punctuation', ')'],
    ]],
    ['a continued line, whose words are arguments', 'helm upgrade x \\\n  chart --wait\nls', [
      ['function', 'helm'], ['variable', 'upgrade'], ['attribute', '--wait'], ['function', 'ls'],
    ]],
    ['key=value arguments, which are not assignments', 'kubectl label pod a=b', [['function', 'kubectl'], ['variable', 'label']]],
  ])('colours bash %s', (_case, source, expected) => {
    expect(kinds(tokenizeCode(source, 'sh'))).toEqual(expected);
  });

  it.each([
    ['sql', "SELECT 'a' -- c\n/* m\nn */ FROM t"],
    ['sql', "DECLARE @n INT = 0x1F; SELECT [a b].c, N'x' FROM #t WHERE d <> 'it''s' AND e[1] > 2"],
    ['bash', '$ git commit -m "x\ny" # z'],
    ['bash', 'A="b c" ./run.sh --x=1 | wc -l >> ${OUT:-o}.txt 2>&1 && echo $? \\\n  done; (cd x)'],
    ['shell', "echo 'q'"],
  ])('reproduces the %s source exactly when its tokens are joined', (language, source) => {
    expect(tokenizeCode(source, language).map((token) => token.text).join('')).toBe(source);
  });

  it('tokenizes unterminated bracketed identifiers in linear time', () => {
    const source = '[A'.repeat(20000);
    const started = Date.now();
    expect(tokenizeCode(source, 'sql').map((token) => token.text).join('')).toBe(source);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('leaves languages it does not know as one plain token', () => {
    expect(tokenizeCode('fn main() {}', 'rust')).toEqual([{ kind: 'text', text: 'fn main() {}' }]);
  });
});

describe('formatJson', () => {
  it.each([
    ['pretty-prints single-line JSON', '{"a":1,"b":[1,2]}', '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}'],
    ['keeps JSON already laid out over lines', '{\n"a": 1}', '{\n"a": 1}'],
    ['keeps invalid JSON as authored', '{"a":', '{"a":'],
    ['keeps a bare scalar as authored', '42', '42'],
  ])('%s', (_case, source, expected) => {
    expect(formatJson(source)).toBe(expected);
  });
});
