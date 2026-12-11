# SignalDeck 贡献指南

## 设计与实现

- 先守住已确立的边界，再比较实现量。架构文档、契约和已接受的决定所规定的组件职责、数据访问范围、控制方向、状态归属和凭据模型，是方案的前提，不拿来与工作量交换；存在不改变边界的可行做法时，优先采用它。确实需要改变边界时，把它作为显式决策提出，写明受影响的条文，以及不改变边界的做法为何不可行。
- 围绕当前核心业务流程和正确结果设计。不为假设中的需求增加功能；已确认适用于当前工作的强制义务或约束仍须满足。是否适用由用户确认；未确认的义务不产生功能交付项。
- 按正常、正当使用设计。保留安全、隐私和运行方面已接受的要求；额外的限流、防滥用或最坏情况处理应有明确需求或实际证据，而非默认加入。
- 不为不可能发生的情况添加错误处理、兜底或校验。信任内部代码和框架的保证，只在系统边界（如用户输入、外部 API）做校验。
- 复用已有代码和依赖。只为解决具体问题才引入 helper、额外的层、特例或抽象。
- 改动只包含必要的内容，不夹带无关清理；任务结束前移除为它创建的临时文件和调试代码。
- 修复已经核实的根因，不围绕未经验证的假设搭建绕行方案。
- 多个方案都能满足需求时，优先沿用项目中合适的做法；没有先例时，采用与项目所用版本相符的官方文档推荐做法，没有官方指引再参考适用的行业惯例。按职责组织源文件，只有职责难区分、行为难定位或改动难审查时才拆分；遵循项目已有的大小限制，没有限制时不用统一行数代替判断。
- 设计或审查公共 API 时，从调用方的角度评估可发现性、抗误用、错误处理、配置和演进。
- 注释解释当前的、不自明的理由、不变量、安全约束或外部系统的怪癖，不复述代码，也不记录变更历史。公共 API 文档描述契约。
- 不围绕假想套餐或配额预先收紧设计。以官方支持的宽松选项作为工作假设，注明什么观察会触发复核，不把假设写成实测事实；若具体限制决定已接受需求能否实现，在目标环境核实。
- **技术可行性评审。** 按已明确的需求，结合完整业务流程判断方案在技术上能否实现。发现方案与适用法律、合同条款或标准冲突时，简要注明依据和实际影响。只有该限制使所需功能在技术上无法实现时，才将其列为技术阻碍，并指出受阻的具体环节。已说明的冲突仅在事实变化或影响当前决策时重提。评审范围包含合规性或上线条件时，将适用限制纳入最终结论。

### 工作流契约

- 包或 Workflow key、业务字段名、资源或插件 ID 只供定位、授权及追溯，不能作为选择业务表单、执行器或结果解释的分支。不得把 `demo/` 当平台测试输入、打包内容或启动默认值。
- 新声明先定义闭合的版本化[契约](docs/workflow-contract.md)，再同步 parser、校验、compiler/hash、API、编辑器、导入导出与测试。拒绝不支持的约束；保持缺省省略的 canonical 行为，不在重跑、读取历史或服务端校验时补默认值。用独立最小 fixture、全新包名和改名字段验证。
- 架构边界变更有实际方案、取舍和验收时，写同层 ADR；已接受的领域非目标见[产品范围](docs/product.md#产品范围)。

### 源代码职责与规模

<!-- write-project-docs:development-source-size:start -->
本规则约束手写源代码的职责边界和规模。行数只决定何时审查，不是上限；是否拆分由[职责自检](#职责自检)决定：自检通过的长文件可以保留，自检不通过的短文件也应拆分。任何拆分都必须改善职责、依赖方向、可测试性或变更隔离，不能为了数字破坏内聚。行数按物理行计算，以 `wc -l` 为准。

#### 适用范围

本规则适用于承载业务行为、交互行为、状态管理、编排、适配、数据访问或基础设施行为的普通手写源文件。以下内容不套用规模信号和职责自检，但仍须清晰、可审查并遵守项目架构：

- 能由确定流程重新生成的代码；
- 数据库迁移和不可分割的历史演进记录；
- schema、协议、目录、映射表和其他以声明数据为主的文件；
- 第三方或 vendored 代码；
- 测试快照、固定样例和大规模测试数据；
- 因完整叙事或端到端流程而保持内聚的集成测试。

不得把行为代码伪装成配置、宏、回调、生成代码或数据表来规避本规则。

#### 职责自检

三问只需读取文件头部、导出符号和调用关系即可回答；每一问不通过时都直接给出拆分边界。

1. **职责能否单句表述**：能否用一个不含连词（和、与、以及、`and`）、不依赖 `utils`、`helpers`、`common`、`core`、`base`、`manager`、`misc` 之类空泛词的名词短语，说清文件的主职责？必须用连词时，连词两侧就是两个职责，按其边界拆分；只能用空泛词命名时，说明文件尚未形成职责，应把符号按真实归属移入对应模块。
2. **依赖是否跨层**：文件的 import 是否只跨越[架构说明](ARCHITECTURE.md)允许的层？同时直接依赖传输框架、持久化实现、领域模型和外部 SDK 的文件，无论长短都已跨层。越层的那组依赖及其调用代码就是应当抽出的部分：移入允许的层，或建立接口明确的新模块。
3. **导出面是否内聚**：各导出符号的调用方集合是否有重叠？调用方完全不相交的符号不属于同一职责，按调用方集合分组拆分。

文件因可验证的结构原因长期无法通过某一问时，把该例外及理由记录在[架构说明](ARCHITECTURE.md)；例外不改写本规则。

#### 规模审查信号

- 文件达到约 240 行时，提前检查其主职责、依赖方向和自然拆分边界。
- 普通手写行为文件超过 300 行时执行一次职责自检；三问全部通过即可继续，不需要在变更说明中补充论证；任一问不通过，按该问指出的边界拆分。
- 函数或方法达到约 50 行时，检查是否混合了多个阶段、抽象层、错误处理策略或副作用；保留较长函数时应能说明其连续性和可测试边界。

#### 拆分原则

- 按领域、模块、状态生命周期、输入输出或副作用边界拆分；新职责放入已有的正确模块，或建立接口明确的新模块，不以方便访问作为放置依据。
- 入口、组合根和路由层保持轻薄，主要负责装配、调度和边界转换；不为它们设置脱离项目事实的统一行数上限。
- 禁止机械拆分：按行数切成 `part1`、`part2` 或含义不明的同级文件；把无关逻辑集中到通用 `utils`、`helpers` 或“公共”模块；增加只做透传的包装层、代理层或无业务含义的接口；通过嵌套回调、宏、配置或生成步骤隐藏复杂度；只移动代码而不形成新的职责边界或测试边界。

#### 遗留大文件

- 已存在的大文件不因行数本身成为无关变更的重构目标，但修改时不得继续加入新的独立职责。
- 变更历史可以证明拆分边界：文件中某一区段在最近若干次提交中从未与其余部分一起修改，说明它有独立的变更原因，其范围即为拆分边界。
- 本次变更附近存在安全、自然且可验证的拆分边界时，优先抽取该边界并运行适用验证；拆分会扩大范围、改变行为或缺少验证条件时，保持本次修改局部化，并在变更说明中解释未拆分的原因。

#### 新增文件与交付

- 新增文件必须在[架构说明](ARCHITECTURE.md)中有明确的归属模块；没有时先确定归属再实现。
- 完成前，对本次新增或修改后超过 300 行的普通手写行为文件执行职责自检，列出未通过的文件（没有就明确写“无”），并为每个列出的文件给出拆分边界，或按[遗留大文件](#遗留大文件)说明为何保持局部化。
<!-- write-project-docs:development-source-size:end -->

## 运营背景

- 不代项目假定经营主体、经营地点或上线市场。信息未定时保持设计与市场无关；已知地点不等于要求本地化或分析该市场的合规问题。

## 兼容与迁移

- 默认不为假想调用方保留旧实现、别名、回退、双读写或格式转换。明确要求的兼容性，以及仍受支持的调用方、升级或恢复契约必须保留。
- 替换实现时，在授权范围内同步调用方、配置、派生契约、测试和文档，移除已退役路径；不借机扩大清理范围。
- 只有非生产数据受影响时，表结构或数据的改动直接切换，不为保留这些数据写分阶段或可回滚迁移、回填、双读双写或数据转换。
- 已确认尚无生产部署，且无升级、恢复或保留义务依赖历史时，可在获准修改迁移的任务中重写、合并或重新生成基线。出现生产部署配置、部署作业、生产环境文件或用户说明时，重新核对前提。
- 已有生产部署时，保证在生产运行的迁移正确，不改写或合并已发布的迁移。本地库可丢弃不代表可以删除迁移历史。更新部署事实本身不改变现行迁移政策。

现有数据库由 `create_all` 初始化，不提供旧数据自动迁移，见[数据演进](docs/data-model.md#初始化与-schema-演进)。优先用新表而不是扩展现有表；新镜像切换前只读核对 Core schema。除冻结和升级合同外，没有单独声明长期外部 API、配置或 schema 兼容承诺。

## 验证改动

- 优先运行能覆盖改动行为的最小范围检查。用户或项目要求全量回归，或更窄的检查不足以验证改动时，再运行全套。通过后，只有后续修改、失败或尚未解决的实质风险才需要重跑或扩大范围。
- 写通用且正确的实现，不写只能让检查通过的实现：不硬编码测试期望值，不为让检查通过而削弱测试、屏蔽真实错误或删除必要行为。测试本身有错，或要求不合理、不可行时，直接指出，不绕过。
- 优先在可观察的行为边界上复用已有覆盖。不写只复述实现或只为提高覆盖率的测试，除非该行为本身是契约。
- 修复缺陷时，若能在可观察的行为边界上复现，补一个修复前失败的回归测试。
- 预期行为有意改变时，同步更新对应测试；这不属于削弱测试。
- 测试结果须确定，不依赖执行顺序，也不依赖外部服务，除非被测对象就是该集成。
- 不添加或保留只为证明某次编辑、删除或清理已完成的测试，例如搜索源码文本，或检查某个路径、字段、符号已不存在；这类工作靠审查或任务结束前删除的临时检查确认。表达持久可观察契约的负向测试要保留，例如鉴权、拒绝非法输入、禁止的副作用和兼容性保证。
- 项目有 e2e 验收文档时，按其当前验收记录选择场景。每个场景以记录中的“已评估至”提交为比较基点，没有时以最近通过的提交为基点。对每个场景运行 `git diff <比较基点> <受验提交>`，按受影响的用户流程、契约、部署配置和运行环境选出要重跑的场景；没有通过记录的场景视为受影响，现有场景未覆盖的新行为补充场景。未选中的场景沿用原结论，前提是其环境、夹具和断言仍适用；它的“已评估至”改为受验提交，最近通过的提交不变。影响范围无法可靠界定，或运行环境、工具链版本的变化波及多个流程时，扩大到全量。运行成本低的自动化用例直接全跑。
- 场景通过后，在记录中写入受验提交的完整 SHA、环境或部署标识和证据，并删去它的“已评估至”。失败、受阻或未验证的场景保留原通过记录和“已评估至”，注明本轮状态。从未提交的工作区构建得到的结果可以记录，但不更新通过提交和“已评估至”。记录的提交从当前分支不可达时（如历史改写或压缩合并之后），改指默认分支上与它的差异不影响该场景的提交，并注明依据；找不到时，不可达的“已评估至”删去，不可达的最近通过的提交按该场景没有通过记录处理。

## 文档

- 说明目标和高层现状、职责与契约边界、必须遵守的规则、决策理由与取舍，以及领域术语的确切含义。
- 一条内容只在删掉后会让读者（包括 Agent）做错事，或会丢失仓库其他地方查不到的信息时才写。不写读者默认就会做对的事。不写两件事“无关”“不需要考虑”之类的否定声明，它们会把本不相关的事物带进每次判断；只有存在会引向错误关联的具体诱因（如命名相近、残留的旧调用路径、反复出现的同类错误）时才写，写在诱因所在的位置并说明原因。
- 对话中的纠正和一次性说明默认只作用于当前任务。只有它陈述的事实或约束会在以后的任务中重复起作用，且符合上一条时，才写入文档或 `AGENTS.md`；用户提过不是写入理由。
- 文档描述当前状态。内容过时后直接改写或删掉，不写变更、完成或删除的经过，这些由 git 历史承担。CHANGELOG、ADR、约束登记（CONSTRAINTS.md）和验收记录本身记录历史，不受此限。
- 保留执行和验收方法、故障恢复与回滚步骤、已知限制和未决的工程事项，以及演进与兼容策略。
- 不规定实施细节。代码、配置或 schema 已能表达的内容，只链接权威文件。逐段提取实现描述中独有的约束、理由、限制或恢复方法。
- 外部链接限于公开权威资料、项目自有的主机和代码仓库（含私有仓库）及本地开发地址。受限材料、会话、临时分享或仓库外本机路径承载的事实写入正文，纯指引整句删除。
- 仓库含多个可独立构建或部署的应用或包时，跨应用或包的内容写在根目录，只涉及其中一个的内容写在它的目录，层与层之间只链接，不复述。
- 有多个 ADR 目录时，编号全仓唯一，新 ADR 取全仓下一个空号。

项目正式文档用中文，局部 agent 指引用英文。根模板保留其原文。相对链接指向唯一权威正文，不写提交或部署过程及一次性证据路径。[索引](docs/README.md)列出入口；变动权威路径、锚点或作用域时同步链接和脚本。对受特定路径或主题触发的文档，使用开头的“读取时机／适用路径”声明。`write-project-docs:*` 区域由人维护，编辑正文时保留配对的起止标记。

项目文档不增设审批、汇报、人员、排期、运营指标或治理流程；已确立的工程操作、验证与部署命令按权威文档维护。

## 界面文案

- 删掉一句话若不会让用户做错事，也不会丢失同屏其他地方找不到的信息，就不必保留。同一事实只说一次，放在最接近相关操作的位置。
- 只有会改变用户行动时才显示提示。正常状态不挂横幅；空区块和未启用功能的区块不渲染。
- 不在界面解释数据模型、校验顺序、配置名、内部标识或算法；标签足够清楚时，不另加文字解说控件。
- 精简解释，不删保护措施。保留不可逆操作或金融操作的明确确认、同屏唯一展示的值，以及承担实际功能的文字。

具体可见行为见[产品范围](docs/product.md#产品范围)，视觉系统见[前端架构](frontend/ARCHITECTURE.md)。专家模式也不展示内部身份、schema 或源码输入；用户的原文及业务附件按原样保留。

## 提交约定

- 每个提交只包含相关改动，保持可独立审查。
- 使用 Conventional Commits：`<type>: <description>`。类型为 `feat`、`fix`、`chore`、`refactor`、`docs`、`test`、`build`、`ci` 或 `perf`。仅在有助于理解时加 scope，写作 `<type>(<scope>): <description>`。
- 描述仅反映实际差异，使用英文小写祈使语气，末尾不加句号。主题尽量不超过 72 个字符；一般只写主题，必要时再加正文。

## 拉取请求（PR）

- 标题沿用项目的提交主题格式；包含多个提交时，选最能概括整体变更的表述。提交格式含类型时，类型以整体变更为准。
- 正文用英文，按以下顺序组织，省略没有内容的部分：
  - `Summary`：一至三句话说明改了什么及原因。
  - `Changes`：列出主要变更，必要时按领域分组。明确指出数据模式、迁移、配置、环境变量和公共 API 的变化；破坏性变更以 `**Breaking:**` 开头。
  - `Testing`：列出实际运行的命令及结果；未运行检查时写 `Not tested`。与本次改动无关的失败，写明失败项与现象。
  - `Notes`：仅写审查者需要了解的限制、合并后的手动步骤或需重点审查的事项。
- 仅依据分支差异和提交撰写正文；只在分支名、提交或请求提及时引用关联议题。不写工期、工作量估算或人员安排。

## 开发环境与依赖

- Backend：`backend/pyproject.toml` 要求 Python >=3.13；CI、应用镜像和固定 Core 执行环境使用 Python 3.13.13，CI 与应用镜像使用 uv 0.11.7。worker 用 uv 按 Python 3.13.13 为每个 Core 制品建立执行环境，热更新开发、E2E 和部分 backend 测试都需要 uv 能提供该版本（可先运行 `uv python install 3.13.13`）。
- Frontend：`frontend/package.json` 要求 Node >=24 并固定 pnpm 10.30.1；CI 使用 Node 24，镜像中的前端构建阶段使用 Node 26。
- 应用与三个插件共用同一个镜像，因此共用根 `Dockerfile` 固定的 Python 3.13.13、uv 0.11.7 和 Node 26 构建阶段；各插件仍有自己的 `pyproject.toml`、冻结锁文件和独立虚拟环境，Core 升级依赖不代表插件同步升级。
- 依赖以 `backend/uv.lock` 和 `frontend/pnpm-lock.yaml` 为准，按锁文件安装，普通环境准备不升级依赖。
- 本地栈、未指定数据库时的测试容器和镜像检查需要 Docker；热更新开发、真实 Temporal 的 backend 测试、E2E 和 ablation 需要 [Temporal CLI 1.8.3](#temporal-cli)。

```bash
(cd backend && uv sync --frozen)
(cd frontend && pnpm install --frozen-lockfile)
```

### FastAPI 版本上限

`backend/pyproject.toml` 把 FastAPI 限制在 `>=0.136.3,<0.137`：FastAPI 0.137 把 `include_router` 的路由嵌套为私有的 `_IncludedRouter`，使 0.64b0 之前的 `opentelemetry-instrumentation-fastapi` 在部分路由匹配（例如 405）时崩溃；0.64b0 需要 `opentelemetry-sdk>=1.43`，而锁定的 Logfire 版本把 SDK 限制在 1.43 以下。解除前先核对目标 Logfire 版本的依赖元数据允许 `opentelemetry-sdk>=1.43`，并确认整个依赖集合能同时解析出 `opentelemetry-instrumentation-fastapi>=0.64b0`；只看到 SDK 上限放宽不够。满足后修改 FastAPI 约束，在 `backend/` 中重新锁定并打印实际解析版本：

```bash
uv lock --upgrade-package fastapi --upgrade-package logfire \
  --upgrade-package opentelemetry-instrumentation-fastapi
uv run --frozen python - <<'PY'
from pathlib import Path
import tomllib

names = {"fastapi", "logfire", "opentelemetry-sdk", "opentelemetry-instrumentation-fastapi"}
for package in tomllib.loads(Path("uv.lock").read_text())["package"]:
    if package["name"] in names:
        print(f'{package["name"]}: {package["version"]}')
PY
```

核对完整锁文件 diff，再在同一目录对候选依赖组合运行以下回归（数据库准备见 [Backend 测试数据库](#backend-测试数据库)），它们依次覆盖 Core 包编辑、Finance 业务 HTTP、Logfire instrumentation 注册，以及经过 instrumentation 的 `/api/runs` 的 GET-only/405 行为。这些回归和适用的后端门禁全部通过后，才移除上限及其注释，并删除 [`.github/dependabot.yml`](.github/dependabot.yml) 中的 `fastapi` ignore 规则。

```bash
uv run pytest \
  tests/test_platform_api.py::test_definition_editor_uses_canonical_immutable_source \
  tests/test_independent_plugins.py::test_finance_owned_crud_compile_upload_and_immutable_agent_reports \
  tests/test_runtime_config_health.py::test_create_app_instruments_fastapi_with_logfire \
  tests/test_core_api.py::test_run_catalog_is_get_only_with_logfire_instrumentation
```

## 开发启动

Node 26 镜像构建按 [Dockerfile](Dockerfile) 用 `npm install -g` 安装指定版本 pnpm，不使用 `corepack enable`。

完整本地栈由 [`start.sh`](start.sh) 以 Docker Compose 运行，启动、插件选择、停止和本地数据保留见 [`README.md`](README.md#快速开始)；正式镜像与生产 Compose 的配置见[部署说明](docs/operations.md)。本地栈不向宿主机发布 PostgreSQL 和 Temporal RPC 端口，宿主机进程不能使用 `db:5432` 或 `temporal:7233`。

热更新开发在宿主机运行各进程，需要一个宿主机可访问、只属于本次开发实例的 PostgreSQL 16 和 [Temporal CLI](#temporal-cli)。在仓库根目录为 API、dispatcher 和 worker 的每个终端设置相同的 `DATABASE_URL`、`AGENT_PLATFORM_ENCRYPTION_KEY` 和以下变量，使三者读写同一组绝对目录：

```bash
export SIGNALDECK_RUNTIME_MODE=local
export TEMPORAL_ADDRESS=127.0.0.1:7233
export SIGNALDECK_ARTIFACT_DIR="$PWD/.signaldeck-dev/artifacts"
export SIGNALDECK_CORE_ARTIFACT_DIR="$PWD/.signaldeck-dev/core"
export SIGNALDECK_CORE_ENV_DIR="$PWD/.signaldeck-dev/core-environments"
mkdir -p "$PWD/.signaldeck-dev/temporal"
```

然后在各终端分别运行（已有 Temporal 时复用其地址，跳过第一条）：

```bash
"${TEMPORAL_CLI:-/tmp/sd-temporal-bin/temporal}" server start-dev --ip 127.0.0.1 --port 7233 --db-filename "$PWD/.signaldeck-dev/temporal/target.db"
(cd backend && uv run uvicorn app.main:app --reload --host 127.0.0.1 --port 8000)
(cd backend && uv run python -m app.workers.command_dispatcher)
(cd backend && uv run python -m app.workers.artifact_worker --serve)
(cd frontend && pnpm dev --host 127.0.0.1)
```

API、dispatcher 和 worker 缺一不可，职责见 [`backend/README.md`](backend/README.md)。Vite 默认端口为 5173，开发构建的 API client 默认访问 `http://127.0.0.1:8000/api`，改用其他 backend 时设置 `VITE_API_BASE_URL`；backend 默认只接受 5173 和 4173 端口上 `127.0.0.1`、`localhost` 的跨域请求，前端改用其他地址时设置 `CORS_ALLOWED_ORIGINS`（逗号分隔）。API 每次重载时若 Core 源码有变化就发布新的 Core 制品，worker 为它建立新的执行环境；已有 Run 继续使用其绑定的制品，所以 `.signaldeck-dev/` 下的制品和产物是恢复所需数据，不随源码更新清空。

平台默认不安装工作流；需要启动时导入时，把 `SIGNALDECK_WORKFLOW_DATA_DIR` 设为自备工作流目录的绝对路径，导入语义见[独立数据导入与分发](docs/workflow-contract.md#独立数据导入与分发)。宿主机开发不会自动登记插件：插件按 [`plugins/README.md`](plugins/README.md#build-and-run) 单独运行，登记的 endpoint 必须能从 worker 进程访问。

## 测试数据库与 E2E 环境

### Temporal CLI

Temporal CLI 1.8.3（内含 Server 1.31.2）的默认路径为 `/tmp/sd-temporal-bin/temporal`。在 macOS arm64 上安装：

```bash
curl -fsSL https://github.com/temporalio/cli/releases/download/v1.8.3/temporal_cli_1.8.3_darwin_arm64.tar.gz \
  -o /tmp/sd-temporal-cli.tar.gz
mkdir -p /tmp/sd-temporal-bin
tar -xzf /tmp/sd-temporal-cli.tar.gz -C /tmp/sd-temporal-bin
/tmp/sd-temporal-bin/temporal --version
```

其他平台下载同一版本对应的发布包；CI 用 [`install-temporal-cli.sh`](.github/scripts/install-temporal-cli.sh) 安装并校验 Linux x86_64 版本。backend 测试和 ablation 只读取 `TEMPORAL_CLI`，缺省为上述路径；E2E 启动器依次使用 `TEMPORAL_CLI`、上述路径和 PATH 中的 `temporal`，版本不是 1.8.3（Server 1.31.2）时拒绝启动。

### Backend 测试数据库

Backend pytest 的数据库 fixture 依次使用 `TEST_DATABASE_URL`、`DATABASE_URL`。两者都未设置时，fixture 通过 Docker 启动或复用容器 `signaldeck-target-test-postgres-volume`（`pgvector/pgvector:pg16`，数据在命名卷 `signaldeck-target-test-postgres-data`），它只绑定 `127.0.0.1`，宿主机端口默认随机，可用 `LOCAL_POSTGRES_PORT` 指定。设置 `SIGNALDECK_TEST_POSTGRES_DIR` 时改用该宿主机目录和容器 `signaldeck-target-test-postgres`。出现 `could not open/remove file ... Permission denied` 时，不要放宽目录权限或用 SQL GRANT 掩盖存储错误，应取消该目录设置改用默认卷，或用上述 URL 选择可用实例。

连接账户需能访问 `postgres` 管理库并创建、删除数据库：每个数据库 fixture 创建独立的 `signaldeck_test_*` 库并在结束时删除，不清空任何应用数据库。自动创建的容器和卷在测试后保留。

### Playwright E2E

`pnpm test:e2e` 以及下文的 integrated、fault 配置都由 Playwright 启动一套自有环境：Temporal dev server、fake OpenAI-compatible provider、Notes/Finance/Oracle 插件、dispatcher、固定制品 worker、backend 和前端 preview。它不复用已有服务，也不连接已有 Temporal。

- 数据库只取 `DATABASE_URL`（不读 `TEST_DATABASE_URL`），未设置时使用 backend 默认的 `signaldeck:signaldeck@localhost:25432/signaldeck`。PostgreSQL 须已可连接，账户权限同上；启动器为 Core 和每个插件创建 `signaldeck_e2e_*` 库，结束时只删除这些库。以 `LOCAL_POSTGRES_PORT=25432` 运行过 pytest 后，其自动创建的容器即满足该默认地址。
- 模型使用 fake provider，Finance 使用确定性行情，连接预设只写入临时目录，Logfire 凭据和 OTLP 导出地址被清空：不需要真实 LLM key，也不向外发送遥测。
- 前端构建与 preview 共用 `SIGNALDECK_E2E_BUILD_DIR` 指定的目录，默认 `dist`。非 integrated 配置的前端 API 地址优先取环境中的 `VITE_API_BASE_URL`，未设置时指向 E2E backend，因此不要在运行 E2E 的 shell 中导出开发用的该变量。backend CORS 只允许所配前端端口上的 `127.0.0.1` 与 `localhost`。同时运行多套 E2E 时，每套使用不同的端口和构建目录。
- 结束时停止自有进程，删除临时目录（Temporal 数据、制品、Core 包和执行环境）与自有数据库；截图和报告写入 Git 忽略的目录。

| 服务 | 默认端口 | 覆盖变量 |
| --- | --- | --- |
| backend API（fixture 的 API 请求跟随该端口） | 8001 | `SIGNALDECK_E2E_BACKEND_PORT` |
| 前端 preview | 4173 | `SIGNALDECK_E2E_FRONTEND_PORT` |
| Temporal dev server | 17233 | `SIGNALDECK_E2E_TEMPORAL_PORT` |
| fake OpenAI-compatible provider | 18081 | `SIGNALDECK_FAKE_PROVIDER_PORT`；backend 使用的完整地址可用 `SIGNALDECK_FAKE_PROVIDER_BASE_URL` 改写 |
| Notes 插件 | 18082 | `SIGNALDECK_E2E_NOTES_PORT` |
| Finance 插件 | 18083 | `SIGNALDECK_E2E_FINANCE_PORT` |
| Oracle 插件 | 18084 | `SIGNALDECK_E2E_ORACLE_PORT` |
| 通用测试插件（仅 integrated 配置） | 18085 | `SIGNALDECK_E2E_GENERIC_PORT` |

测试编写约束见 [`backend/tests/AGENTS.md`](backend/tests/AGENTS.md) 和 [`frontend/e2e/AGENTS.md`](frontend/e2e/AGENTS.md)。

## 检查、测试与构建

以下门禁与 [CI](.github/workflows/ci.yml) 一致，按受影响范围运行；只改文档时核对链接并运行 `git diff --check`。完整 backend `pytest` 需要上文的数据库与 Temporal CLI；`tests/test_notes_browser.py` 和 `tests/test_finance_page.py` 还会构建插件 UI 并用 Playwright Chromium 打开页面，因此先安装前端依赖和 Chromium。

```bash
(cd backend && uv run ruff check app tests)
(cd backend && uv run black --check app tests)
(cd backend && uv run isort --check-only app tests)
(cd backend && uv run mypy app)
(cd backend && uv run pytest)
```

```bash
(cd frontend && pnpm lint)
(cd frontend && pnpm typecheck)
(cd frontend && pnpm build)
(cd frontend && pnpm test:run)
(cd frontend && pnpm exec playwright install --with-deps chromium)
(cd frontend && pnpm test:e2e)
```

机器负载高时，完整 Vitest 和真实 Temporal 测试可能超时：降低并发（如 `pnpm test:run --maxWorkers=2`）或单独重跑，不要放宽超时或断言。

部署配置、网关生成器和运维 skill 脚本的单元测试：

```bash
python3 -m unittest discover -s docker -p 'test_*.py'
python3 -m unittest discover -s frontend/gateway -p 'test_*.py'
for tests in .agents/skills/*/scripts/tests; do python3 -m unittest discover -s "$tests" -p 'test_*.py'; done
```

CI 的步骤以 [ci.yml](.github/workflows/ci.yml) 为准；额外的集成与故障场景按[端到端验收](docs/platform-e2e.md)选择。CI 只上传 Trivy 报告，不上传 Playwright 报告或 trace。本地单独复现一个 spec 用 `(cd frontend && pnpm exec playwright test e2e/<name>.spec.ts)`，HTML 报告写入 Git 忽略的 `frontend/playwright-report/`；trace 只在第一次重试时记录，本地默认不重试。

CI 不运行以下套件，按改动范围补充：

```bash
(cd frontend && pnpm exec playwright test --config playwright.integrated.config.ts)
(cd frontend && pnpm exec playwright test --config playwright.fault.config.ts)
python3 docker/test_plugin_gateway.py
```

- integrated 配置额外启动通用测试插件，把各插件登记为同源挂载，由 Vite preview 代理 `/api` 与 `/_plugins/<mountKey>/`，再运行 `integrated-plugins.spec.ts`（只在该配置下执行）和 `shell.spec.ts`。修改插件宿主、挂载登记或插件页面时运行。
- fault 配置串行运行 `faults.spec.ts`，在插件关闭后再停止启动器自有的 Temporal，核对历史结果和调用证据仍可读取。普通 E2E 也运行该 spec，只跳过停止 Temporal 的分支；改动涉及执行服务停止后的历史读取时运行 fault 配置。
- `docker/test_plugin_gateway.py` 需要 Docker，用自己的临时容器和网络验证实际 Nginx 的无口令访问、凭据剥离、编码路径、内部接口隔离与离线上游。修改 `docker/nginx.conf.template` 或 `frontend/gateway/` 时运行。

插件自身的测试与镜像冒烟见 [`plugins/README.md`](plugins/README.md)，Finance 页面、模板和报告的浏览器回归见 [`plugins/finance/README.md`](plugins/finance/README.md#验证)。

修改根 `Dockerfile`、插件制品内容或生产 Compose 行为时运行 `docker build .`，再按[部署说明](docs/operations.md#健康检查与本地验证)运行 `docker/verify_deployment.py`。所有变更最后运行 `git diff --check`。

## 发布

`./release.sh patch --dry-run` 预览一次发布：只打印将执行的修改和命令，不改文件，也跳过干净工作区与分支检查。正式发布运行 `./release.sh patch`（或 `minor`、`major`、明确的 `X.Y.Z`；`--yes` 跳过确认）。脚本要求位于干净且已包含最新 `origin/main` 的 `main`，当前六处版本一致，目标版本更高，标签在本地和远端都未被使用；随后同步 `VERSION`、`backend/VERSION`、`backend/pyproject.toml`、`backend/uv.lock` 中的项目版本、`frontend/VERSION` 与 `frontend/package.json`（插件版本各自独立），运行 `uv lock --check`、`/health` 版本测试和前端构建并确认只改动了这六处，再提交 `chore: bump version to X.Y.Z`、打 `vX.Y.Z` 标签并推送 main 与标签。脚本不部署实例；CI 的 `version-sync` job 要求六处版本一致。

`v*` 标签触发 [`Docker Images`](.github/workflows/docker-images.yml)：其 `verify-ci` job 每 30 秒查询一次发布提交上的 `ci.yml` 运行，最多约 40 分钟；只有结论为 success 才构建并推送那个 `linux/arm64` 应用镜像，失败、取消或超时都拒绝发布。推送 main 和 PR 不发布镜像；手动运行跳过 `verify-ci`，也不移动 `latest`。镜像名、完整标签（含手动运行的标签）和部署时的版本固定见[部署说明](docs/operations.md#发布与镜像版本)。发布进行中不要再推送 main：CI 会取消同一分支上进行中的运行，包括发布提交的 CI。手动运行不再选择服务，只构建同一个镜像。[`cleanup.yml`](.github/workflows/cleanup.yml) 只删除 7 天前的工作流运行记录（至少保留 3 条），从不删除镜像版本：历史多架构镜像的各平台 manifest 没有标签，删除未打标签的版本会破坏仍在使用的固定插件和回滚镜像。

实例巡检、备份与恢复演练、发布和带门禁的部署由 `.agents/skills/` 下的三个运维 skill 执行，入口见[运维](docs/operations.md#备份排障与恢复)。

<!-- write-project-docs:shared-contributing:start -->
## 当前开发策略

**开发档位：`MVP`。** 确认[产品范围](docs/product.md)和[验收合同](docs/platform-e2e.md#验收标准)，完成最小可观察的端到端闭环，覆盖核心错误路径及适用的测试、检查与构建。非核心通用能力、推测性兼容层和生产加固不默认加入。

### 不可越过的边界

开发档位不豁免既有安全、隐私、凭据、数据完整性、兼容合同与必需检查，也不授予数据操作或外部写入权限。真实用户、不可丢弃数据、外部流量或试点运维出现时重评为 `PILOT`；需一般可用性或持续生产支持时重评为 `PRODUCTION`。环境边界见[运维](docs/operations.md#部署边界)。

### 完成定义

实现及可观察行为符合已接受的范围，保持职责与依赖方向；代码、机器合同、验证和唯一权威文档已同步。交接列出受影响的验收合同、验证结果、实际限制及职责自检不通过的文件。不得把密钥、个人数据、生成产物或无关改动纳入提交。
<!-- write-project-docs:shared-contributing:end -->
