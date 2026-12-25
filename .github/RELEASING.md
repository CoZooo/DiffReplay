# DiffReplay 发布指南

**简体中文** · [English](RELEASING.en.md)

[release.yml](workflows/release.yml) 在 GitHub 发布最新正式版时运行。它只发布当前标签对应的源码，不提交代码、不修改标签。Paseo 继续使用 Git 来源；npm 上的 `diffreplay-cli` 只分发独立命令行和 Web UI，安装后命令是 `diffreplay`。

## 首次配置

1. 将工作流和脚本随源码推到默认分支。GitHub 的 **Actions → Release DiffReplay → Run workflow** 默认只预演。可在运行结果中下载全部 7 个包。PR 也只执行测试和打包。
2. npm 首次发布需要使用有权限的账号完成一次。根项目保持私有，发布时只使用新构建的 `dist/diffreplay-cli.tgz`。先核对预检中的包名、版本和文件清单，再确认发布。

   ```sh
   npm whoami
   npm run package
   npm publish ./dist/diffreplay-cli.tgz --dry-run --access public
   npm publish ./dist/diffreplay-cli.tgz --access public
   npm view diffreplay-cli version
   ```

3. 在 npmjs 的 **diffreplay-cli → Settings → Trusted Publisher → GitHub Actions** 填写：所有者 `CoZooo`、仓库 `DiffReplay`、工作流文件名 `release.yml`（不含路径），Environment 留空，允许直接 `npm publish`。工作流使用 [OIDC](https://docs.npmjs.com/trusted-publishers/)，无需保存 npm 令牌。
4. 要自动提交 Paseo Git 更新，在 [Actions secrets](https://github.com/CoZooo/DiffReplay/settings/secrets/actions) 设置 `PASEO_TOKEN`。需使用原提交账号 CoZooo 可以在 `getpaseo/plugins` 创建公开 Issue 的凭据，例如仅含 `public_repo` 权限、有过期时间的 classic PAT。仓库内置的 `GITHUB_TOKEN` 无法替你在另一个仓库发帖。令牌仅传给提交步骤。不设置也可以，任务摘要会提供手动提交链接。
5. Orca 使用仓库根清单、版本标签及 GitHub 主题 `orca-plugin` 自动收录。保留这个主题即可；[查看收录状态](https://orca.dev/plugins/CoZooo/DiffReplay)。

## 发新版

在干净的工作区使用 Node.js 26.14.0、Python 3.10+ 和 Git。完整的本地测试需要 Orca CLI。首次开发先安装依赖：

```sh
npm ci --ignore-scripts
npm ci --prefix plugins/paseo --ignore-scripts
```

以 1.0.1 为例：

```sh
npm run release:prepare -- 1.0.1
npm test
git status --short
```

核对并提交版本文件、锁文件、根目录清单和各插件生成模块，推送到 GitHub。然后在 **Releases → Draft a new release** 选择这个提交，创建 `v1.0.1`，填写发布说明并作为 **latest** 正式发布。也可以在该提交上推送标签后运行：

```sh
gh release create v1.0.1 --verify-tag --title "DiffReplay 1.0.1" --generate-notes --latest
```

仅推送分支或标签不会触发发布。预发布、草稿和编辑已有 Release 也不会自动发包。不要重复使用旧版本号。

## 查看结果和重试

- **build**：校验版本一致性、已提交的运行模块、两种 Orca 安装入口和测试。对 npm 包执行发布预检和隔离安装，存档 14 天。
- **assets**：检查正式版、提交与 Orca 条件，上传缺失的 6 个 ZIP 和 CLI 包。重跑时校验 SHA-256；若同名内容不同则停止，不覆盖原文件。
- **npm** 与 **paseo** 在附件验证通过后独立执行。npm 已发布同版本同内容则跳过。Paseo 会先查注册表与审核记录，再按 Git、Workspaces、Utils 提交标签子目录和提交 SHA。提交不代表审核通过。若上一版尚在审核，等待结束后重新运行最新版本。
- 失败后优先用 **Re-run failed jobs**。也可用 `gh workflow run release.yml --ref v1.0.1 -f publish=true` 对带有该工作流的最新正式标签补发。普通分支不能启用正式发布。已发布的旧版不因推送工作流而自动补发。
