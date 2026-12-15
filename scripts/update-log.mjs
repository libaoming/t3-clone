// 刷新更新日志：把某一天的提交、任务和 PR 写进 docs/log/<日期>.md，并重建目录页。
// 用法：bun run log [YYYY-MM-DD]，默认今天。只改标记之间的内容，正文不动。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const DIR = join(ROOT, "docs/log");
const SLUG = "libaoming/t3-clone";
const REPO = `https://github.com/${SLUG}`;
const PAGES = "https://libaoming.github.io/t3-clone";
const BLOCK = /<!-- github:start -->[\s\S]*<!-- github:end -->/;

const run = (cmd, args) =>
  execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
// GitHub 接口偶尔断线，最多试 4 次
const ghList = (kind, fields) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return JSON.parse(run("gh", [kind, "list", "-R", SLUG, "--state", "all", "--limit", "1000", "--json", fields]));
    } catch (error) {
      if (attempt === 4) throw error;
      Bun.sleepSync(attempt * 1000);
    }
  }
};
// 日期一律按东八区算
const dayOf = (time) =>
  time ? new Date(Date.parse(time) + 8 * 3600_000).toISOString().slice(0, 10) : null;
const escape = (text) => text.replace(/[\\`*_[\]<>|]/g, "\\$&");

const day = process.argv[2] ?? dayOf(new Date().toISOString());
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.error("日期格式应为 YYYY-MM-DD");
  process.exit(1);
}

const commits = run("git", ["log", "--reverse", "--format=%H%x09%aI%x09%s"])
  .split("\n")
  .map((line) => line.split("\t"))
  .filter(([, time]) => dayOf(time) === day)
  .map(([hash, , ...subject]) => `- [\`${hash.slice(0, 7)}\`](${REPO}/commit/${hash}) ${escape(subject.join(" "))}`);

const item = (verb, { number, title, url }) => `- ${verb} [#${number}](${url}) ${escape(title)}`;
const issues = ghList("issue", "number,title,url,createdAt,closedAt").sort((a, b) => a.number - b.number);
const prs = ghList("pr", "number,title,url,mergedAt").sort((a, b) => a.number - b.number);
const tasks = [
  ...issues.filter((i) => dayOf(i.createdAt) === day).map((i) => item("新建", i)),
  ...issues.filter((i) => dayOf(i.closedAt) === day).map((i) => item("关闭", i)),
  ...prs.filter((p) => dayOf(p.mergedAt) === day).map((p) => item("合并", p)),
];

const block = [
  "<!-- github:start -->",
  "<details>",
  `<summary>GitHub 上的记录：${commits.length} 个提交，${tasks.length} 个任务</summary>`,
  "",
  "**提交**",
  "",
  ...(commits.length ? commits : ["- 无"]),
  "",
  "**任务**",
  "",
  ...(tasks.length ? tasks : ["- 无"]),
  "",
  `[当天的全部提交](${REPO}/commits/main/?since=${day}&until=${day})`,
  "",
  "</details>",
  "<!-- github:end -->",
].join("\n");

const file = join(DIR, `${day}.md`);
const template = `# ${day} · 待写标题\n\n> 待写：一句话说清今天做了什么。\n\n<!-- github:start -->\n<!-- github:end -->\n`;
const before = existsSync(file) ? readFileSync(file, "utf8") : template;
if (!BLOCK.test(before)) {
  console.error(`${file} 缺少 github:start / github:end 标记，没有改动`);
  process.exit(1);
}
writeFileSync(file, before.replace(BLOCK, () => block));

// 目录页：标题取每篇第一行，摘要取第一段引用，封面取第一张图
const days = readdirSync(DIR).filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort();
const rows = days.map((name) => {
  const text = readFileSync(join(DIR, name), "utf8");
  const title = text.match(/^# \S+ · (.+)$/m)?.[1] ?? "无标题";
  const summary = text.match(/^> (.+)$/m)?.[1] ?? "";
  const cover = text.match(/!\[[^\]]*\]\(([^)]+)\)/)?.[1];
  const image = cover ? `<a href="${name}"><img src="${cover}" width="360" alt="${title}"></a>` : "";
  const date = name.slice(0, 10);
  const explain = existsSync(join(ROOT, "docs/explain", `${date}.html`))
    ? `<br><br>[▶ 互动讲解](${PAGES}/explain/${date}.html)`
    : "";
  return `| ${image} | **[${title}](${name})**<br>${date}<br><br>${summary}${explain} |`;
});
const index = join(DIR, "README.md");
const indexText = readFileSync(index, "utf8");
writeFileSync(
  index,
  indexText.replace(/<!-- list:start -->[\s\S]*<!-- list:end -->/, () =>
    ["<!-- list:start -->", "| 画面 | 做了什么 |", "|---|---|", ...rows.reverse(), "<!-- list:end -->"].join("\n"),
  ),
);

console.log(`${day}：提交 ${commits.length}，任务 ${tasks.length}，共 ${days.length} 篇`);
