// 从客户端使用的常量读地址，避免发版检查维护另一份镜像名单。
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function rustUrls(root, file, id) {
  const rust = readFileSync(join(root, "src-tauri/src", file), "utf8");
  const section = rust.split(`const ${id}:`)[1]?.split("];")[0];
  const lines = (section ?? "").split("\n").slice(1).map(s => s.trim()).filter(s => s && !s.startsWith("//"));
  const values = lines.map(line => line.match(/^"(https:\/\/[^"\s]+)",?$/)?.[1]);
  if (!values.length || values.some(v => !v)) throw new Error(`无法完整读取 ${file} 中的 ${id}`);
  const urls = values.map(s => new URL(s));
  if (new Set(urls.map(u => u.host)).size !== urls.length || urls.some(u => u.username || u.password || u.search || u.hash)) {
    throw new Error(`${id} 只支持每个站点一个无凭据、无参数的公开链接`);
  }
  return urls;
}
