"use strict";

const fs = require("node:fs/promises");
const { Writable } = require("node:stream");
const { createInterface } = require("node:readline/promises");
const { adminHash } = require("../src/accounts");

async function main() {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error("请直接在交互终端运行，密码不接受命令行参数。");
  // Let readline handle backspace and Unicode, but never echo the input.
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = createInterface({ input: process.stdin, output: silent, terminal: true, historySize: 0 });
  rl.on("SIGINT", () => rl.close());
  let value;
  try {
    process.stderr.write("输入管理员密码（至少 12 个字符，输入不显示） ");
    const first = await rl.question("");
    process.stderr.write("\n请再次输入 ");
    if (first !== await rl.question("")) throw new Error("两次输入不一致，未写入文件。");
    value = await adminHash(first);
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
  await fs.writeFile(".env.admin", `BLOG_ADMIN_PASSWORD_HASH=${value}\n`, { flag: "wx", mode: 0o600 });
  console.log("已生成 .env.admin。请移除 .env 中的明文密码，用 npm start 重启。");
}

main().catch(error => {
  console.error(error.code === "EEXIST" ? "已有 .env.admin，已取消以免覆盖。" : error.message);
  process.exitCode = 1;
});
