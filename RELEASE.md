# myfinal 发版规范

正式发版统一使用 [Release (fork)](https://github.com/MY-Final/new-api/actions/workflows/release-fork.yml)。该工作流自动递增版本号、创建标签，并在同一次运行中构建 Linux 发布包和多架构 Docker 镜像。

## 发版前检查

1. 确认用户明确要求发版或 Publish。仅提交、合并或推送分支时，到分支推送完成为止。
2. 确认目标提交已推送到 `origin/myfinal`，核对远端提交哈希和本次更新范围。
3. 检查 GitHub Actions 是否已有同一提交的发版记录。已有任务运行中或已成功时，不重复触发；失败时优先在原记录中重跑失败任务。

## 触发方式

在 GitHub Actions 中选择 `Release (fork)` → `Run workflow`，按下表填写，或使用下方命令。两种方式任选其一。

| 参数 | 填写规则 |
| --- | --- |
| 工作流分支 | `myfinal` |
| `ref` | 显式填写 `myfinal`，避免使用默认值 `main` |
| `version` | 留空，自动递增 `v1.0.0-cicd-test.N` |
| `notes` | 填写本次完整更新摘要，覆盖上次发版以来的主要变更 |

```shell
gh workflow run release-fork.yml --repo MY-Final/new-api --ref myfinal -f ref=myfinal -f notes="本次更新摘要"
```

执行前将命令中的摘要替换为实际内容。若 CLI 未登录，可通过 GitHub 网页触发同一工作流。若缺少权限或无法确认触发结果，先告知用户并核查运行记录。禁止直接推送版本标签或分别触发 Linux、Docker 工作流来替代统一发版。

## 结果核对

核对版本标签指向的提交，确认 Linux Release 和 Docker 多架构镜像均已发布成功。向用户报告版本号、提交哈希、Actions 运行链接及各项结果。构建期间标明当前状态，服务器部署状态单独核实。
