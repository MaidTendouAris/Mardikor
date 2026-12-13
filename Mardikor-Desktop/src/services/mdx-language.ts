import type * as Monaco from "monaco-editor/editor";
import { language as markdown, conf } from "monaco-editor/languages/definitions/markdown/markdown.js";

export function registerMdx(monaco: typeof Monaco) {
  const { languages } = monaco;
  languages.register({ id: "mdx", extensions: [".mdx"] });
  const syntax: Monaco.languages.IMonarchLanguage = {
    ...markdown,
    tokenPostfix: ".mdx",
    tokenizer: {
      ...markdown.tokenizer,
      // Only the first line can open a YAML header. Every exit enters the same Markdown body.
      root: [
        [/^\uFEFF?---\s*$/, { token: "metatag", switchTo: "@frontmatter" }],
        [/^.*$/, { token: "@rematch", switchTo: "@body" }],
      ],
      frontmatter: [
        [/^---\s*$/, { token: "metatag", switchTo: "@body" }],
        [/\s+/, "white"],
        [/#.*$/, "comment"],
        [/[^#\s[\]{},:]+(?=\s*:(?:\s|$))/, "attribute.name"],
        [/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'/, "string"],
        [/[,:|>[\]{}-]/, "delimiter"],
        [/\b(?:true|false|null)\b/i, "keyword"],
        [/\d+(?:\.\d+)?\b/, "number"],
        [/[^\s,:#{}[\]]+/, "string"],
      ],
      body: [
        [/^(\s{0,3})(\x60{3,}|~{3,}).*$/, "string", "@fence.$2"],
        [/^(?:import|export)\b/, "keyword", "@esm"],
        ...markdown.tokenizer.root,
      ],
      fence: [
        [/^\s{0,3}$S2[\x60~]*\s*$/, "string", "@pop"],
        [/.+/, "string"],
      ],
      linecontent: [
        [/(\x60+)(?!\x60).*?\1(?!\x60)/, "variable.source"],
        { include: "@jsx" },
        ...markdown.tokenizer.linecontent,
      ],
      esm: [[/^\s*$/, "", "@pop"], { include: "@js" }],
      jsx: [
        [/<\/?[A-Za-z_$][\w$:.-]*/, "tag", "@tag"],
        [/<\/?>/, "tag"],
        [/\{/, "delimiter.bracket", "@expression"],
      ],
      note: [
        [/\*\//, "comment", "@pop"],
        [/[^*]+|\*/, "comment"],
      ],
      tag: [
        [/\/?>/, "tag", "@pop"],
        [/[\w:-]+/, "attribute.name"],
        [/"[^"]*"|'[^']*'/, "attribute.value"],
        [/\{/, "delimiter.bracket", "@expression"],
        [/=/, "delimiter"],
      ],
      expression: [[/\}/, "delimiter.bracket", "@pop"], { include: "@js" }],
      template: [
        [/\x60/, "string", "@pop"],
        [/\x24\{/, "delimiter.bracket", "@expression"],
        [/\\.|[^\x60\\$]+|\$/, "string"],
      ],
      js: [
        [/\/\/.*$/, "comment"],
        [/\/\*/, "comment", "@note"],
        [/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/, "string"],
        [/\x60/, "string", "@template"],
        { include: "@jsx" },
        [
          /\b(?:import|export|from|const|function|let|var|return|as|default|if|else|true|false|null|undefined|async|await|new|class|extends|this|for|of|in|while|switch|case|break|try|catch|throw|typeof|yield)\b/,
          "keyword",
        ],
        [/\b(?:0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[Ee][-+]?\d+)?)\b/, "number"],
        [/[a-z_$][\w$]*(?=\s*\()/i, "type.identifier"],
        [/[a-z_$][\w$]*/i, "identifier"],
        [/=>|[()[\]<>:=+*/?!&|%,;.-]/, "delimiter"],
      ],
    },
  };
  languages.setMonarchTokensProvider("mdx", syntax);
  const brackets: [string, string][] = [
    ["{", "}"],
    ["[", "]"],
    ["(", ")"],
  ];
  languages.setLanguageConfiguration("mdx", {
    ...conf,
    brackets,
    comments: { blockComment: ["{/*", "*/}"] },
    autoClosingPairs: [...brackets, ['"', '"'], ["'", "'"], ["\x60", "\x60"]].map(([open, close]) => ({
      open,
      close,
    })),
  });
  const snippets = [
    ["import React Hooks", "import { ${1:useState} } from 'react'\n\n$0"],
    ["useState", "const [${1:value}, ${2:setValue}] = useState(${3:0})$0"],
    ["useEffect", "useEffect(() => {\n  $0\n}, [${1}])"],
    ["useMemo", "const ${1:value} = useMemo(() => ${2:compute()}, [${3}])$0"],
    [
      "export function",
      "export function ${1:Component}(${2:props}) {\n  return (\n    <div>$0</div>\n  )\n}",
    ],
    ["details", "<details>\n<summary>${1:Summary}</summary>\n\n$0\n\n</details>"],
    [
      "Tabs",
      '<Tabs defaultValue="first">\n<TabItem value="first" label="${1:Title}">\n\n$0\n\n</TabItem>\n</Tabs>',
    ],
    ["TabItem", '<TabItem value="${1:key}" label="${2:Title}">\n\n$0\n\n</TabItem>'],
    ["import MDX", "import ${1:Part} from './${2:part}.mdx'\n\n<${1:Part} />"],
  ];
  languages.registerCompletionItemProvider("mdx", {
    triggerCharacters: ["<"],
    provideCompletionItems(model, pos) {
      const word = model.getWordUntilPosition(pos);
      const prefix = model
        .getLineContent(pos.lineNumber)
        .slice(0, word.startColumn - 1)
        .endsWith("<");
      return {
        suggestions: snippets
          .filter(([, value]) => !prefix || value.startsWith("<"))
          .map(([label, value]) => ({
            label,
            kind: languages.CompletionItemKind.Snippet,
            insertText: value,
            insertTextRules: languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range: new monaco.Range(
              pos.lineNumber,
              word.startColumn - Number(prefix),
              pos.lineNumber,
              word.endColumn,
            ),
          })),
      };
    },
  });
}

// Only direct typing closes tags. A paste, a command or a model refresh stays byte faithful.
export function closeMdxTag(editor: Monaco.editor.IStandaloneCodeEditor) {
  const typing = editor as Monaco.editor.IStandaloneCodeEditor & { onDidType: Monaco.IEvent<string> };
  return typing.onDidType((text) => {
    const model = editor.getModel(),
      pos = editor.getPosition();
    if (text !== ">" || model?.getLanguageId() !== "mdx" || !pos || editor.getSelections()?.length !== 1)
      return;
    const line = model.getLineContent(pos.lineNumber);
    const prefix = line.slice(0, pos.column - 1);
    const name = /<([A-Za-z_$][\w.$-]*)(?:\s[^<>]*)?>$/.exec(prefix)?.[1];
    if (
      !name ||
      /\/\s*>$/.test(prefix) ||
      /^(img|br|hr|input|meta|link|source|wbr)$/i.test(name) ||
      line.slice(pos.column - 1).startsWith("</" + name + ">")
    )
      return;
    if (inMdxCode(model, pos.lineNumber, prefix)) return;
    editor.executeEdits("mdx-close", [
      {
        range: {
          startLineNumber: pos.lineNumber,
          startColumn: pos.column,
          endLineNumber: pos.lineNumber,
          endColumn: pos.column,
        },
        text: "</" + name + ">",
      },
    ]);
    editor.setPosition(pos);
  });
}
function inMdxCode(model: Monaco.editor.ITextModel, line: number, prefix: string) {
  let fence = "";
  let yaml = false;
  for (let i = 1; i < line; i++) {
    const content = model.getLineContent(i);
    if ((i === 1 || yaml) && /^---\s*$/.test(content)) {
      yaml = !yaml;
      continue;
    }
    if (yaml) continue;
    const match = /^\s{0,3}(\x60{3,}|~{3,})(.*)/.exec(content);
    if (match) fence = !fence ? match[1] : match[1].startsWith(fence) && !match[2].trim() ? "" : fence;
  }
  let ticks = "";
  for (const [run] of prefix.matchAll(/(?<!\\)\x60+/g)) {
    if (!ticks || ticks === run) ticks = ticks ? "" : run;
  }
  return !!(fence || yaml || ticks);
}
