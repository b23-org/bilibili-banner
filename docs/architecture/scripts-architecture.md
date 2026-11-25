# Scripts 自动化工具链设计

本文档阐述 `scripts/` 目录下全部自动化工具链的系统架构设计、底层数据流模型、核心图像算法以及工程维护红线。

---

## 一、工具链总体架构与协同闭环

`scripts/` 目录承担了项目从**外部数据采集**、**离线视觉治理**到**元数据合规校验**的全生命周期工程支撑，包含三个互相解耦又高度闭环的核心子系统：

```mermaid
flowchart TD
    subgraph S1["1. 采集流水线 (scripts/grab)"]
        direction TB
        G1["分区网络探测与抓取"] --> G2["跨分区合并去重"]
        G2 --> G3["双实体派生 (单图/动画)"]
        G3 --> G4["纯内存秒级投影去重"]
        G4 --> G5["暂存下载与原子提升发布"]
        G5 --> G6["Manifest 严格排序并原子同步"]
    end

    subgraph S2["2. 视觉治理工具 (scripts/clean-logo)"]
        direction TB
        C1["扫描未归档白色 Logo"]
        C2["无依赖原生 PNG 解码与轮廓特征提取"]
        C3["软 IoU 轮廓比对 / 层次聚类"]
        C4["本地页面对比与 JSON 草稿"]
        C5["点击批量执行，更新引用并归档"]
    end

    subgraph S3["3. 一致性校验守门 (scripts/check-data)"]
        direction TB
        V1["源码动态推导 JSON Schema 并校验"]
        V2["Manifest 与物理磁盘切片双向孤儿检测"]
        V3["Banner ID 与 YYYY/MM 目录结构映射校验"]
        V4["自底向上递归检测并安全清理空目录"]
    end

    S1 -->|直存新切片与结构化元数据| S2
    S2 -->|收敛变种白名单防判重回流| S1
    S3 -->|质量守门确保无死链与孤儿文件| S1
    S3 -->|验证治理后数据双向严格对齐| S2
```

### 1. 采集直存与两阶段离线治理解耦设计
为了保证在 CI/CD 与定时任务中无人值守运行，系统将“网络资产抓取”与“变种数据清洗”解耦为两个独立工具链：
- **主流水线纯自动化直存 (`pnpm grab`)**：网络下载管道保持零交互、零阻塞。所有未命中已知库的资源（包含切片与新 Logo）如实直存入库并登记至 Manifest，完全适配自动化调度。
- **两阶段离线数据治理 (`pnpm clean-logo`)**：
  - **阶段一（本地页面审查）**：扫描未收录的白色 Logo，解码轮廓并评估居中度偏差，在浏览器中展示对比图片与测量数据，标记自动保存为本地 JSON 草稿；
  - **阶段二（批量应用与安全归档）**：人工标记多个 Logo 后点击页面“批量执行”，工具批量改写 Manifest 重定向至标杆，将变种文件名追加至白名单以防回流，并在 0 引用安全确认后将冗余切片移入 `.cache/variants-logo/{YYYY}/` 临时归档。

---

## 二、Banner 自动化抓取流水线 (`scripts/grab`)

`scripts/grab` 是自动化资产采集的核心系统，入口为 `scripts/grab/pipeline.ts`。

### 1. 流水线核心生命周期
抓取流水线的执行生命周期划分为 9 个高效执行阶段：

```mermaid
sequenceDiagram
    participant API as B站官方 API
    participant Transform as 核心转换与分流
    participant MemoryIndex as loadKnownAssetIndex (纯内存去重集合)
    participant Staging as .cache/staging (下载暂存)
    participant Assets as public/assets (正式库)
    participant Manifest as src/manifest (元数据)

    Note over API,MemoryIndex: 阶段 1~6: 纯内存实时投影、抓取、跨分区合并与判重过滤
    Transform->>MemoryIndex: 遍历 src/manifest 投影切图文件名，合并 logo-rules.json.variants (~20ms)
    API->>Transform: 拉取各分区 Banner 快照并转换实体
    Transform->>MemoryIndex: 检查资源文件名集合是否已全量捕获
    MemoryIndex-->>Transform: 过滤出真正需要抓取的新条目

    Note over Staging,Assets: 阶段 7~9: 并发下载、原子提升发布与 Manifest 同步 (无交互全自动)
    Transform->>Staging: 并发下载图层切图至 staging 目录
    Transform->>Assets: 批量下载 Logo 资源并直存至 public/assets/logo/{year}/
    Staging->>Assets: 将 staging 目录原子提升 (promote) 至正式资产库
    Transform->>Manifest: 批量改写并格式化写回 Manifest
```

### 2. 双实体派生机制 (Dual-Entity Derivation)
B 站动态 Banner API 在返回多图层动画的同时，通常包含一张兜底预览单图。为了保证离线回放体验与静态预览能力，流水线采用双实体生成策略：
- **预览单图实体 (`simple-image`)**：
  - **ID 格式**：`${date}-h${hour}-t${primaryTid}-preview`；
  - **名称规则**：`${displayName} (预览)`；
  - **分类标签**：`["img"]`；
  - **物理目录**：落盘至专属目录 `public/assets/${YYYY}/${MM}/${BannerID}/`。
- **多图层主体实体 (`official_2021`)**：
  - **ID 格式**：`${date}-h${hour}-t${primaryTid}`（无后缀）；
  - **名称规则**：`${displayName}`；
  - **分类标签**：根据图层资源推导为 `["split-layer"]` 或 `["video"]`；
  - **物理目录**：落盘至专属目录 `public/assets/${YYYY}/${MM}/${BannerID}/`。

### 3. 基于全量 Manifest 实时投影与变种白名单的纯内存去重
在媒体切片解耦上云后，系统彻底废除传统的磁盘静态索引文件与全盘扫盘开销，采用轻量高效的纯内存判重体系：
1. **实时秒级投影 (`loadKnownAssetIndex`)**：
   - 随用随算，以全量 `src/manifest/*.json` 作为唯一的真实数据源（Single Source of Truth）；
   - 启动时遍历 2013 年至今全部 Manifest 文件提取所有引用的切图文件名，实测耗时仅约 **20ms**，零磁盘缓存维护成本。
2. **防范反向修剪与判重回流闭环 (The Dedup Loophole)**：
   - 历史上被人工确认可替换的变种 Logo 文件名，收敛记录于 `scripts/data/logo-rules.json` 的 `variants` 数组中；
   - 纯内存判重在初始化时将 Manifest 投影集合与 `variants` 取并集（Union）；
   - 只有条目的图层、预览和 Logo 全部已知时，才判定为“已捕获”；新 Banner 仍正常下载原 Logo 并写入原引用，抓取阶段不进行替换。已知变种再次落盘后，由 `clean-logo` 预选并经用户确认清理。

### 4. 暂存区与原子发布机制 (Atomic Promotion)
为了避免网络异常或下载中断导致正式资产库出现破损半成品：
- **Staging 暂存**：所有图层与切片首先并发下载至 `.cache/staging/${BannerID}/`；
- **原子提升**：条目所有切片完整落地后，通过目录重命名原子提升至 `public/assets/${YYYY}/${MM}/${BannerID}/`。若目标已存在则先备份，在提升异常时触发事务回滚，确保正式资产库的原子完整性。
- **Manifest 格式化与严格排序**：写入 `src/manifest/{YYYY}.json` 时，强制预览实体（`-preview`）排在第 1 位（索引 0），其余条目按主分区 TID 升序与小时数升序排列。


## 三、白色 Logo 视觉审查与离线清洗 (`scripts/clean-logo`)

`scripts/clean-logo` 是专门针对 B 站官方白色切图边缘留白微调变种的离线治理工具。共享规则保存在 `scripts/data/logo-rules.json`，供抓取去重与清理审查使用；规则内容不因目录迁移而修改。

### 1. 核心图像算法与特征分析
为了保证工具链轻量通用，工具在纯 TypeScript 中实现无第三方 C++ 原生库依赖的图像处理：
- **原生 PNG 解码器 (`decodePngRgba`)**：
  支持 Color Type 6 (RGBA)、4 (Grayscale+Alpha)、3 (Indexed)、2 (RGB)、0 (Grayscale)，完整适配 Adam7 隔行扫描与 Paeth 滤波预测器。
- **几何与居中度诊断 (`evaluateBBoxCentering`)**：
  提取可见像素的最小外接矩形（Alpha BoundingBox），并计算其在画布中的偏移距离，自动输出如 `🎯 正中心`、`*(偏左 2px, 偏上 1px)*` 的直观标签。
- **软 IoU 轮廓比对 (`calculateLogoSimilarity`)**：
  将有效区域投射至 48x24 归一化网格，计算形状轮廓交并比（Soft IoU）。
- **层次聚类 (`clusterWithCompleteLinkage`)**：
  在新年份冷启动（无标杆）时，采用完全链接层次聚类将相似切片自动归组，推举居中度高、面积大的切片作为组内基准。

### 2. 本地浏览器审查工作流

```mermaid
flowchart LR
    A["pnpm clean-logo"] --> B["Node 本地服务 + HTML 审查页面"]
    B --> C["标记多个 Logo，自动保存 JSON 草稿"]
    C --> D["点击批量执行"]
    D --> E["校验输入并备份数据"]
    E --> F["更新 Manifest 和规则，归档旧图"]
    F --> G["重新扫描，自动刷新页面"]
```

运行 `pnpm clean-logo`，打开终端给出的本地地址。`--year YYYY` 可限制年份，`--port PORT` 可修改默认端口 4174。需要准备本地 `public/assets/logo/` 素材；代表 Banner 链接使用网站开发服务的默认地址（需另行运行 `pnpm dev`，默认端口 5173）。

- **页面审查**：年份导航、固定标杆预览、候选图片和尺寸信息、深色/棋盘格背景。未知候选默认“暂不处理”；命中 `variants` 且本年有可用标杆的候选自动预选“替换为标杆”，选择框以琥珀色和“已知变种 · 自动预选”文字区分。已知变种不受白色判定、相似度阈值或聚类组大小过滤，算法分数仍独立展示；本年缺少标杆时仅展示候选。可标记“设为标杆”“保留，后续免检”“替换为标杆”；每年只允许一个标杆，相似组不代表独立替换目标。
- **草稿保存**：保存至 `.cache/logo-review-all.json` 或 `.cache/logo-review-{YYYY}.json`。标记可跨年份累计，保存时不重扫、不刷新；重启服务后恢复。草稿绑定扫描内容指纹，过期草稿需要清空并重新审查。不同年份范围的草稿独立保存。人工选择优先于自动预选，“暂不处理”显式保存，清空标记也会记录取消决定；刷新或执行其他标记后，不会重新勾选这些候选。过期草稿不会被自动预选覆盖，清空后重新审查。
- **批量执行**：按钮作为人工确认，处理当前草稿中除“暂不处理”之外的标记。先校验候选、标杆、输入内容指纹及归档目标，再计算全部 Manifest 和规则变更。归档前确认待替换图片的引用归零。
- **备份与失败处理**：在 `.cache/logo-backups/{批次}/` 保存原始数据和 `operation.json` 移动记录，然后写入数据并移动旧图至 `.cache/variants-logo/{YYYY}/`。普通执行异常尝试回滚；失败时保留草稿并显示错误，不自动刷新。强制结束进程或断电不保证自动恢复，可根据批次备份和移动记录手动恢复。
- **执行后刷新**：成功后清空已应用标记、重扫并刷新页面，恢复年份与滚动位置。若执行已成功但后续重扫或草稿清理失败，页面明确提示，避免将其误报为替换失败。
- **服务边界**：仅监听 `127.0.0.1`，检查 Host 和写请求 Origin，只提供审查界面与候选图片。单实例锁 `.cache/clean-logo.lock` 防止多个审查服务并行修改；异常退出留下锁时，确认旧进程停止后再删除锁文件。执行期间不要同时运行抓取或其他元数据写入工具。

`scan.ts` 返回扫描数据，`review.ts` 提供决策校验、内容指纹与草稿写入，`apply.ts` 负责批量修改，`server.ts` 提供本地接口，`ui/` 保存界面。页面 TypeScript 由 Node.js 24 内置类型剥离能力提供给浏览器，无需单独打包。工具不参与网站构建或 Cloudflare 部署，也不更新 R2。

旧的 `--scan` / `--apply` 参数仅返回迁移提示，不再读取 `.cache/logo-review.md`。旧 Markdown 决策不会自动迁移。

---

## 四、数据一致性校验与目录合规检查 (`scripts/check-data`)

`scripts/check-data` 负责保障全量元数据与物理磁盘资产严格对齐，是数据质量的核心守门工具。

### 1. Single Source of Truth 动态 Schema 校验
- 系统直接调用 `ts-json-schema-generator`，从 TypeScript 核心定义文件 `src/types.ts` 中的 `BannerEntry` 动态推导 JSON Schema；
- 使用 `Ajv` 对 `src/manifest/*.json` 的所有条目进行严格格式与字段校验；
- 杜绝维护静态 JSON Schema 产生的分步不同步问题，实现“代码定义即校验契约”。

### 2. 双向孤儿与完整性检测
校验流水线执行严格的“双向对齐”策略，不放过任何断链或无主切片：
1. **正向资源存在性校验**：
   Manifest 中所有 `src` 引用（图片、视频、JSON、音频、模型、字体、Logo 与扩展资源）必须在物理磁盘真实存在。若不存在报 `missing-asset`。
2. **Logo 年份一致性校验**：
   校验 Banner 所属年份与引用的 `logo/YYYY/` 年份是否匹配，防止跨年份误引用。若不匹配报 `logo-year-mismatch`。
3. **反向孤儿资源检测**：
   标准 Banner 目录、`logo/` 与 `extensions/` 下的所有物理切片，必须至少被一个 Manifest 条目引用。若存在未引用的冗余文件报 `extra-asset`。
4. **Banner ID 与物理目录双向映射**：
   - 校验 `ref.id` 符合 `YYYY-MM` 的目录结构映射；
   - 所有 Banner（包括 `interactive`）都必须满足物理目录与 Manifest 配置的双向映射。若不匹配报 `missing-asset-directory` 或 `missing-manifest-config`。
5. **结构化资产契约校验**：
   - AssetRef 必须使用规范的项目相对路径，并满足声明类型与文件扩展名一致；
   - 季节 Renderer 资产必须归属于自身 `ref.id` 目录，snow/petals 资产必须位于各自的 `extensions/` 命名空间；
   - 同一路径不得声明为多种资源类型；
   - GLB 的 JSON chunk 不得引用外部 buffer 或 image URI，防止运行时绕过统一资产管线。

### 3. 自底向上空目录清理
- 扫描 `public/assets/` 目录树，自动排除 `.DS_Store` 干扰；
- 采用自底向上的深度遍历算法识别所有空目录；
- 在 `--clean` 参数下执行安全删除，保持资产库整洁。

---

## 五、工程设计准则与维护红线

| 维度 | 核心原则 | 违反后果 |
| :--- | :--- | :--- |
| **抓取流水线交互** | 主流水线 `pnpm grab` 保持 100% 纯自动化与零交互，遇新切片如实直存 | 阻塞终端并发，阻碍 CI/CD 自动化集成调度 |
| **去重判重索引** | 坚持纯内存实时投影（`loadKnownAssetIndex`），严禁恢复任何形式的持久化索引文件或扫盘参数 | 破坏新克隆环境开箱即用能力，增加磁盘缓存失效与维护成本 |
| **Logo 治理闭环** | 确认替换变种时必须同步追加至 `logo-rules.json.variants` 并归档切片 | 导致历史已抓取 Banner 发生判重回流，触发重复下载 |
| **物理切片处置** | 治理工具通过 0 引用校验后安全移入 `.cache/variants-logo/`，严禁无备份硬删除 | 丢失原始切图证据，无法追溯历史对齐状态 |
| **数据源契约** | `check-data` 坚持从 `src/types.ts` 动态推导 Schema，禁止手写维护静态 Schema 文件 | 产生定义漂移与双重维护负担 |
