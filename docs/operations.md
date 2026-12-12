# 运维

## 部署边界

SignalDeck 面向可信内网的单一操作者。应用、Core API 和网关开放的插件业务 API 不要求口令；工具授权、凭据加密、业务 scope 与内部接口隔离不因此放宽。不要直接暴露给公网。若增加外部用户、不可丢弃数据、正式生产流量或明确兼容承诺，重新评估访问边界、开发档位、数据恢复和升级约束。

[源码本地栈](../README.md#快速开始)使用开发版 Temporal；服务器使用已发布的镜像和 [生产 Compose](../docker/compose.production.yml)。服务器不编译源码；固定 Core worker 首次补建执行环境时需要访问锁文件中的公共下载源，之后复用已保留的环境和缓存。

巡检、部署或恢复前，先核实本次任务指定的主机、Compose 项目与配置布局。

## 发布与镜像版本

发布流程见[贡献指南](../CONTRIBUTING.md#发布)。手动运行 [`Docker Images`](../.github/workflows/docker-images.yml) 只发布 `manual-<完整提交 SHA>` 标签。

部署时把应用镜像固定为 `ghcr.io/coachpo/signaldeck:vX.Y.Z@sha256:<digest>`，digest 可用 `docker buildx imagetools inspect ghcr.io/coachpo/signaldeck:vX.Y.Z` 查看。插件角色用独立的 `SIGNALDECK_PLUGIN_IMAGE` 固定到自己的标签或 digest。插件自身的版本号（`plugins/<插件>/VERSION`）是发布描述中的 `releaseId`，不是镜像标签。

Public 的 GHCR 包可匿名拉取；私有包需在服务器用具有 `read:packages` 的 classic PAT 执行 `docker login ghcr.io -u <用户名>`。公开仓库不会让镜像包自动公开。

## 首次部署

需要 arm64 宿主机、Docker Compose [2.20.2 或以上](https://github.com/docker/compose/releases/tag/v2.20.2)（`depends_on.required`），且对应镜像可拉取。`compose.production.yml` 以绑定挂载使用同目录的数据库与 Temporal 初始化脚本和 Temporal 动态配置，因此服务器检出与镜像相同的发布标签；将 shell 变量 `env_file` 设为检出目录外 `production.env` 的绝对路径：

```bash
git clone https://github.com/coachpo/signaldeck.git
cd signaldeck
git checkout vX.Y.Z
python3 docker/create_env.py --output "${env_file:?}" \
  --app-image "ghcr.io/coachpo/signaldeck:vX.Y.Z@sha256:<digest>" \
  --plugin-tag "sha-$(git rev-parse HEAD)"
```

`create_env.py` 按 [`production.env.example`](../docker/production.env.example) 写入权限 0600 的 `production.env`（默认路径见[生成器](../docker/create_env.py)）。以后更新沿用同一个 env 文件和项目名，不重新生成密码或 key。

```bash
sdcompose() {
  docker compose -p signaldeck \
    --env-file "${env_file:?}" \
    -f docker/compose.production.yml "$@"
}
sdcompose config --quiet
sdcompose pull
sdcompose up -d
sdcompose wait bootstrap
sdcompose ps --all
```

一次性初始化服务结束后显示 `Exited (0)` 属正常；`wait bootstrap` 只表示登记步骤结束，不代表模型或外部 provider 可用。数据库、Temporal RPC 和插件端口都不发布到宿主机，只有 app 绑定 `127.0.0.1` 上的 `APP_PORT`（默认 8089）；从其他机器访问时执行 `ssh -N -L 8089:127.0.0.1:8089 <主机>` 后打开 `http://localhost:8089`，或接入可信反向代理。

新实例没有工作流，添加方式见[独立数据导入与分发](workflow-contract.md#独立数据导入与分发)。模型凭据只在应用的资源设置中填写，不写入 env 文件、镜像或工作流 YAML。

## 日常更新

在同一检出目录切换到新发布的标签，沿用原 env 文件和项目名。Core 的 `create_all` 只创建缺失的表、不修改已有表（规则见[数据模型](data-model.md)），因此切换前先用新镜像对现有数据库做只读兼容检查；退出码 1 表示不兼容，不要切换：

```bash
git fetch --tags && git checkout vX.Y.Z
new="ghcr.io/coachpo/signaldeck:vX.Y.Z@sha256:<digest>"
SIGNALDECK_IMAGE="$new" sdcompose run --rm --no-deps -T --entrypoint python app \
  -m app.infrastructure.schema_compatibility
```

检查通过后把 env 文件中的 `SIGNALDECK_IMAGE` 改为同一引用，再执行 `sdcompose pull` 和 `sdcompose up -d`。`stop` 和 `down` 保留命名卷；**不要使用 `down -v`**，它会删除全部数据卷。

插件升级不能只改旧服务的镜像标签再 `up`：运行和页面挂载绑定插件 endpoint 与制品 digest，新发布须作为新服务和新上游与旧服务并存。规则见[独立接入与升级](writing-extensions.md#独立接入与升级)。

## 配置与持久化

| 配置 | 说明 |
| --- | --- |
| `COMPOSE_PROFILES`、`SIGNALDECK_PLUGINS` | 两者须一致，同时设为空只启动通用平台。 |
| `AGENT_PLATFORM_ENCRYPTION_KEY` | 资源凭据加密 key；更换后已保存的凭据无法解密。 |
| `EDGAR_CONTACT_EMAIL`、`FRED_API_KEY` | 模板中以注释占位，需要时在私有 env 文件中取消注释并填写；用途见[插件说明](plugins.md#外部数据配置)。 |

数据库密码、由其派生的数据库 URL 和 `TEMPORAL_ADDRESS` 保持生成值；env 文件只供 Compose 读取，不要作为 shell 脚本 `source`。Nginx 网关的请求体上限为 25 MiB。

保留全部[项目卷](../docker/compose.production.yml)：`capy-postgres` 保存五个 PostgreSQL 数据库。卷名由 Compose 项目名限定；不要更换项目名或重命名卷键，否则实例会改用新的空卷。

default namespace 的已完成执行历史保留 7 天；Core 数据库中的运行记录和产物不按这个期限删除。重复初始化保留已有 namespace 设置；升级 Temporal 及其 schema 需按[官方自托管说明](https://docs.temporal.io/self-hosted-guide/deployment)单独验证。Temporal 没有 TLS 或认证，只在本项目内网使用。

## 备份、排障与恢复

升级前记录上一组不可变镜像引用及持久 pin，确认卷、私有 env、加密 key、数据库和内容寻址数据有相互一致、可恢复的备份。缺失执行环境和依赖缓存可重建；丢失 Core 制品、Temporal 历史、引用的产物或插件挂载身份不能靠换回镜像解决。不得使用线上卷做恢复演练。

切换后若版本、schema、进程、数据或实际执行验证失败，停止推进并保留现场；经明确授权后，按失败类型回退上一镜像引用并同步持久 pin，或恢复一致的一组数据。回退不自动修复数据，不覆盖写入不明的记录。恢复后逐项验证镜像、健康、凭据可解析、历史结果与证据可读、等待中的执行能由其冻结制品继续。

本仓库的生产 Compose 模板不适用仅支持外部部署仓库布局的[备份](../.agents/skills/signaldeck-backup-restore/SKILL.md)、[巡检](../.agents/skills/signaldeck-ops-inspect/SKILL.md)和[部署](../.agents/skills/signaldeck-release-deploy/SKILL.md)工具。这些脚本依赖部署仓库的文件布局和版本变量；实际主机、`deploy.sh` 与恢复流程未经核实，使用前确认目标与操作权限。使用私有 GHCR 包前在目标主机核实拉取权限。

## 健康检查与本地验证

```bash
curl --fail http://127.0.0.1:8089/ready
curl --fail http://127.0.0.1:8089/health
curl --silent --output /dev/null --write-out '%{http_code}\n' \
  http://127.0.0.1:8089/api/workflow-packages
sdcompose run --rm --no-deps --entrypoint temporal \
  temporal-namespace operator cluster health
```

`/ready` 经 Nginx 检查 API 与 PostgreSQL，数据库不可用时返回 503；`/health` 返回 API 状态和发布版本；不带凭据的工作流列表请求应返回 200。dispatcher 和 worker 没有 HTTP 探针，这些检查也不代替一次实际工作流运行：用 `sdcompose logs --tail=100 app dispatcher worker bootstrap plugin-mounts` 查看日志，并核对运行终态、结果和证据。

本地构建并隔离验证镜像：

```bash
docker build -t signaldeck:local .
backend/.venv/bin/python docker/verify_deployment.py --app-image signaldeck:local
```

验证器只使用本机 Unix socket Docker 上下文，以随机项目名、端口和密码启动 `compose.production.yml`，不读取仓库 `.env`，不调用模型或外部 provider，结束时只删除本次自有的容器、网络和卷。`--plugin-image <镜像>` 让插件角色使用另一个镜像，默认与 `--app-image` 相同。何时运行见[贡献指南](../CONTRIBUTING.md#检查测试与构建)。
