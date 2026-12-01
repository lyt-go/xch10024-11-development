# 野簿 · 现场记录

现场人员用手机离线记录点位观察和位置，回到网络后仍可核对本机留存的日志。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 观察点位 | `site` | 观察点位 | 点位名称、区域名称、路径编号 |
| 步行路线 | `route` | 步行路线 | 起始点位、终止点位、路段长度 |
| 到访记录 | `visit` | 到访记录 | 到访时刻、观察人员、点位名称 |
| 现场气象 | `weather` | 现场气象 | 云量记录、风力等级、观测时刻 |
| 地表记录 | `surface` | 地表记录 | 地表类型、覆盖程度、观测范围 |
| 采样标记 | `sample` | 采样标记 | 样点编号、采样深度、采样方法 |
| 随手笔记 | `note` | 随手笔记 | 记录地点、观察主题、记录人员 |
| 定位记录 | `location` | 定位记录 | 定位时刻、经纬坐标、定位精度 |
| 照片索引 | `photo` | 照片索引 | 拍摄对象、拍摄时刻、来源设备 |
| 手绘草图 | `sketch` | 手绘草图 | 草图名称、绘制范围、绘制时刻 |
| 物种观察 | `species` | 物种观察 | 物种名称、个体数量、活动迹象 |
| 路况异常 | `hazard` | 路况异常 | 道路名称、通行状况、发现时刻 |
| 随行器材 | `gear` | 随行器材 | 器材编号、校准时刻、电量记录 |
| 草稿整理 | `draft` | 草稿整理 | 草稿标题、修改时刻、对应点位 |
| 日志复核 | `review` | 日志复核 | 记录编号、复核人员、修订说明 |
| 行程汇编 | `bundle` | 行程汇编 | 行程名称、覆盖日期、汇编人员 |
| 定位交付 | `delivery`（独立页面 `/delivery`） | 下载申请 / 定位交付包 | 接收人快照、定位范围（到访）、发出/签收/退回/补发 |
| 交付记录 | `exportlog` | 交付记录 | 交付包编号、接收人快照、当前接收人、凭据状态、交付时刻 |
| 班次交接 | `shift` | 班次交接 | 出发人员、接替人员、交接地点 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `field-notebook:entries` 这一项，或调用 `resetModule(模块)`。

## 工作台使用

移动入口 /desk/index.html。使用 HTTPS 或 localhost 首次在线打开。草稿存于 localStorage，确认的日志存于 IndexedDB。支持定位、离线重开及 JSON 导出，数据按设备及站点保留。

## 按接收人定位的交付包（定位交付工作台）

入口：侧边栏「定位交付」（路由 `/delivery`），领域规则在 `src/domain/delivery.ts`，
读写与交付记录同步在 `src/api/delivery-service.ts`，独立持久化键为
`field-notebook:delivery`（普通台账仍在 `field-notebook:entries`）。

业务约束（均有单元测试覆盖，见 `frontend/tests/`）：

- **按本次交付范围披露定位**：交付包只纳入下载申请勾选的到访，并通过定位记录的
  「关联到访」字段挂接坐标；范围外的定位记录（如另外三条北坡坐标）在数据层就取不到，
  不会出现在下载的 CSV 里。
- **同一次下载的接收人与定位范围始终对应**：生成交付包时把接收人（`receiverSnapshot`）
  与到访范围快照锁定，之后申请单换人只更新 `receiverCurrent`，绝不回写历史包。
- **换人冲突**：已发出的文件仍可凭原交付记录签收；只生成未发出的包在换人时立即作废，
  不能再交给原接收人；原接收人进入阻断名单，随后发起的新下载不能再含北坡坐标。
  负责人可按新接收人继续发起一份范围正确的交付包。
- **逐条签收**：接收人在「到访记录」页对当次**实际已发出且未作废**的凭据逐条签收，
  草稿包、作废包和其他人的包不会出现在签收面板；退回其中一条不影响另一条的已交付状态。
- **按退回补发**：补发文件只含实际退回的那几条到访凭据，已签收条目不重复、范围外坐标
  不带入；补发沿用原交付的实际接收人，并在交付记录中保留来源关系。
- **交付记录是只读投影**：每条交付包同步成一条 `exportlog` 记录，回查时可看到当时生成
  给谁、包含哪两次到访、是否已发出与签收完成，更换接收人不改写实际交付情况。

测试（无需额外依赖，使用 esbuild + Node 内置 `node:test`）：

```bash
cd frontend
npm test
```

