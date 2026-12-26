import {
  constants,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, parse } from "node:path";

export function installSkill(root, t) {
  let folder = realpathSync(root);
  if (folder === realpathSync(homedir()) || folder === parse(folder).root)
    throw Error(t("invalidProject"));
  const source = readFileSync(new URL("../skills/diffreplay/SKILL.md", import.meta.url));
  for (const name of [".agents", "skills", "diffreplay"]) {
    folder = join(folder, name);
    try {
      mkdirSync(folder);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (!lstatSync(folder).isDirectory()) throw Error(t("skillFolder"));
  }

  const path = join(folder, "SKILL.md");
  try {
    writeFileSync(path, source, {
      flag: constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY,
    });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    if (!lstatSync(path).isFile() || !readFileSync(path).equals(source))
      throw Error(t("skillConflict"));
    return { path, changed: false, message: t("skillExists") };
  }
  return { path, changed: true, message: t("skillCreated") };
}
