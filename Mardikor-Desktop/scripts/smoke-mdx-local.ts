import { _electron as electron, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { createServer, connect, type AddressInfo } from "node:net";
fs.mkdirSync(".test-artifacts", { recursive: true });
const dir = fs.mkdtempSync(path.resolve(".test-artifacts/local-"));
const project = path.join(dir, "local.mdx");
const profile = path.join(dir, "profile");
const pkg = {
  name: "mardikor-l4-test",
  private: true,
  scripts: { dev: "node server.cjs" },
  dependencies: { "local-probe": "1.0.0" },
  mardikor: {
    remarkPlugins: [["./remark.mjs", { word: "remark" }]],
    rehypePlugins: ["./rehype.mjs"],
    recmaPlugins: ["./recma.mjs"],
  },
};
fs.writeFileSync(
  project,
  "import {answer} from 'local-probe'\n\n# Probe\n\n<output>{answer}</output>",
);
fs.mkdirSync(path.join(dir, "node_modules/local-probe"), { recursive: true });
fs.writeFileSync(
  path.join(dir, "node_modules/local-probe/index.js"),
  "export const answer = 42;",
);

fs.writeFileSync(
  path.join(dir, "remark.mjs"),
  "export default options=>tree=>{tree.children.find(n=>n.type==='heading').children[0].value=options.word}",
);
fs.writeFileSync(
  path.join(dir, "rehype.mjs"),
  "export default ()=>tree=>{tree.children.find(n=>n.tagName==='h1').properties.id='rehype'}",
);
fs.writeFileSync(
  path.join(dir, "recma.mjs"),
  "export default ()=>tree=>{tree.body.push({type:'ExpressionStatement',expression:{type:'AssignmentExpression',operator:'=',left:{type:'MemberExpression',object:{type:'Identifier',name:'window'},property:{type:'Identifier',name:'recma'},computed:false},right:{type:'Literal',value:'yes'}}})}",
);
fs.writeFileSync(
  path.join(dir, "index.html"),
  '<h1></h1><script type="module" src="/main.ts"></script>',
);
const render = (word: string) =>
  fs.writeFileSync(
    path.join(dir, "main.ts"),
    "const label:string=" +
      JSON.stringify(word) +
      ";document.querySelector('h1')!.textContent=label",
  );
render("Local development");
const reserve = createServer();
await new Promise<void>((r) => reserve.listen(0, "127.0.0.1", r));
const port = (reserve.address() as AddressInfo).port;
await new Promise<void>((r) => reserve.close(() => r()));
pkg.scripts.dev = "vite --host 127.0.0.1 --port " + port + " --strictPort";
fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
const executablePath = process.env.MARDIKOR_TEST_EXECUTABLE;
const app = await electron.launch({
  executablePath,
  args: executablePath ? [project] : [".", project],
  env: {
    ...process.env,
    MARDIKOR_USER_DATA: profile,
    MARDIKOR_HEADLESS: "offscreen",
  },
});
try {
  const page = await app.firstWindow();
  app.process().stdout?.on("data", (x) => console.log(String(x).slice(0, 500)));
  app.process().stderr?.on("data", (x) => console.log(String(x).slice(0, 500)));
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_w, opt) => {
      console.log("Host dialog", opt?.message, opt?.detail);
      return { response: 0, checkboxChecked: false };
    };
  });
  const access = page.getByRole("button", { name: "MDX 权限" });
  await expect(access).toContainText("L1");
  const noTools = () =>
    page.evaluate(async () => {
      try {
        await window.mardikor!.mdxTools({ action: "info" });
        return false;
      } catch {
        return true;
      }
    });
  expect(await noTools()).toBe(true);
  await page.getByRole("tab", { name: "预览", exact: true }).click();
  await page.locator('.document-view-actions [aria-label="MDX 运行配置"]').click();
  await page.locator(".mdx-mode-popup [data-value=local]").click();
  const apply = page.getByRole("button", { name: "确认并启用 L4" });
  await expect(apply).toBeDisabled();
  await page.getByLabel("我信任整个本地目录", { exact: false }).check();
  await apply.click();
  await expect(access).toContainText("L4");
  await expect(page.locator(".mdx-tools")).toContainText("vite --host");
  expect(fs.existsSync(path.join(profile, "mdx-build.jsonl"))).toBe(false);
  await page.getByRole("button", { name: "构建并预览" }).click();
  const opened = (start: string) =>
    app.windows().find((w) => w.url().startsWith(start));
  await expect
    .poll(() => !!opened("mdx-web://"), { timeout: 20000 })
    .toBe(true);
  const web = opened("mdx-web://")!;
  await expect(web.locator("h1#rehype")).toHaveText("remark");
  await expect(web.locator("output")).toHaveText("42");
  expect(
    await web.evaluate(() => (window as unknown as { recma: string }).recma),
  ).toBe("yes");
  console.log(
    "L4 isolated build, local node_modules and all three plugin stages passed",
  );
  await page.getByLabel("127.0.0.1 端口").fill(String(port));
  await page.getByRole("button", { name: "启动开发服务" }).click();
  const address = "http://127.0.0.1:" + port;
  await expect.poll(() => !!opened(address), { timeout: 18000 }).toBe(true);
  const dev = opened(address)!;
  await expect(dev.locator("h1")).toHaveText("Local development");
  expect(
    await dev.evaluate(() => [
      typeof window.mardikor,
      typeof process,
      typeof require,
    ]),
  ).toEqual(["undefined", "undefined", "undefined"]);
  await expect(page.locator(".mdx-tools [role=status]")).toContainText(
    "服务 PID",
  );
  await expect
    .poll(
      () =>
        page.evaluate(
          async () =>
            (await window.mardikor!.mdxTools({ action: "monitor" })).memory,
        ),
      { timeout: 15000 },
    )
    .toBeGreaterThan(0);
  render("Vite update");
  await expect(dev.locator("h1")).toHaveText("Vite update", { timeout: 10000 });
  console.log(
    "Vite TypeScript development, refresh and process metrics passed",
  );
  await page.getByRole("button", { name: "强制停止并回到 L1" }).click();
  await expect(access).toContainText("L1");
  await expect.poll(() => dev.isClosed() && web.isClosed()).toBe(true);
  await expect
    .poll(
      () =>
        new Promise<boolean>((r) => {
          const s = connect(port, "127.0.0.1");
          s.on("error", () => r(false));
          s.on("connect", () => {
            s.destroy();
            r(true);
          });
        }),
    )
    .toBe(false);
  expect(await noTools()).toBe(true);
  const audit = fs.readFileSync(path.join(profile, "mdx-build.jsonl"), "utf8");
  for (const marker of ["准备构建", "构建完成", "npm run dev", "停止服务"])
    expect(audit).toContain(marker);
  console.log(
    "L4 explicit dev server, page isolation, audit, revoke and process-tree stop passed",
  );
} catch (e) {
  const page = await app.firstWindow();
  console.log(await page.locator(".mdx-web-runtime").allTextContents());
  console.log(
    await page
      .evaluate(() => window.mardikor!.mdxTools({ action: "monitor" }))
      .catch(() => null),
  );
  console.log(
    fs.existsSync(path.join(profile, "mdx-build.jsonl"))
      ? fs.readFileSync(path.join(profile, "mdx-build.jsonl"), "utf8")
      : "No builds",
  );
  throw e;
} finally {
  const host = await app.firstWindow().catch(() => null);
  if (host && (await host.locator(".mdx-tools").count()))
    await host
      .evaluate(() => window.mardikor!.mdxTools({ action: "stop" }))
      .catch(() => {});
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
}
