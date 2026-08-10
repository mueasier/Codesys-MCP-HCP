# HCP Works3 工具兼容性列表

## 测试目标

`HCP Works3` 是以 `CODESYS V3.5.17.30` 为基础二次开发的软件。

与原版 CODESYS 无法直接兼容的内容包括：

- `设备组态（Network Configuration）`：设备树组件，用于配置 `ModbusRTU`、`CAN`、`EtherNet`、`EtherNet/IP`、`Profinet`、`EtherCAT` 网络下的设备拓扑。
  - `本地模块配置（Local Module Configuration）`：设备组态的一部分，用于配置本地机架上的 I/O 模块等。
- `资源使用表（Resource Usage）`：用于查看程序、数据、掉电保持区和 `%M`、`%I`、`%Q` 区的容量、使用率与变量冲突。
- FBD、LD、IL 无法与原版直接兼容，也无法转换为 PLCOpen XML。
- 增加了全局 UTF-8 中文支持。

当前仓库针对 `HCP Works3 V1.4.0` 和 `Scripting Addon 4.2.0.0` 优化。本测试用于确认 42 个 MCP 工具在该目标环境中的兼容性，并记录 HCP 专有 API 的限制。

## 测试范围

- 测试及复测日期：2026-08-07、2026-08-10
- HCP 配置：`HCP Works3 V1.4.0`
- Scripting Addon：`4.2.0.0`
- watcher：`0.5.2`
- MCP 模式：`persistent`
- MCP 工具数：42
- 测试项目：`D:\WorkSpace\Code\Codesys\002-TestV17\soft_plc_v17\soft_plc_v17.project`
- 编译回归项目：`D:\WorkSpace\Code\Codesys\005-STUTest\STUTest\STUTest0.6State.project`
- 在线目标：`CODESYS Control Win V3 x64`，设备名 `DESKTOP-IAA32KD`
- 测试方式：只读工具在当前项目执行；离线 CRUD 和重构工具在由当前项目复制出的临时工程执行；在线工具经用户明确批准后直接作用于本地 Runtime；设备配置写入工具使用不存在的测试路径验证脚本路由和错误诊断，避免修改真实设备树。
- 清理要求：测试 POU、DUT、GVL、文件夹、临时工程、归档和额外 HCP 进程均在测试后清理；当前项目重新打开，应用恢复运行并登出。

本文档只说明上述 HCP 配置、项目、设备描述和本地 Runtime 下的实测结果。依赖具体设备描述文件、现场总线节点或 PLC Runtime 的工具，不应直接外推到其他 HCP 项目。

## 判定标准

- **完全可用**：核心功能经过真实调用，结果与工具目标一致。
- **部分可用**：工具可以调用，但返回内容不完整、存在兼容性限制，或因破坏性和持久化副作用只完成了安全范围内的验证。
- **完全不可用**：在当前 HCP 环境中稳定返回错误或不可信结果，核心目标无法实现。

## 汇总

| 兼容性 | 数量 |
|---|---:|
| 完全可用 | 31 |
| 部分可用 | 10 |
| 完全不可用 | 1 |
| 合计 | 42 |

## 完全可用

| 工具 | Addon 4.2.0.0 实测结果 | 备注 |
|---|---|---|
| `launch_codesys` | 已运行时调用成功，HCP 进程数保持为 1 | 幂等行为正常；返回“launched successfully”的文案不能区分新建和复用。 |
| `eval_python` | IronPython 代码在 UI 线程 1 执行成功 | 需要显式执行 `import scriptengine`；工具描述所称预置 `scriptengine` 全局变量与实测不符。 |
| `get_codesys_status` | 返回 `ready`、`persistent`、PID 和 session | 持久化会话状态正常。 |
| `get_current_project` | 返回 `soft_plc_v17.project`、完整项目路径和 `Dirty: false` | 无参数只读查询；不打开或切换项目。HCP 的 `projects.all` 包含内部 compiled-library，因此工具不返回误导性的项目计数。 |
| `open_project` | 当前项目和临时工程均成功打开 | HCP 只允许一个 primary project；切换前需要关闭当前 primary project。 |
| `create_project` | 从指定 `.project` 文件复制、打开并保存临时工程 | 文件模板模式通过；注册模板名称模式未覆盖。 |
| `save_project` | 当前项目和临时工程保存成功 | watcher 连续处理多次保存后仍正常。 |
| `create_pou` | Function Block POU 创建成功 | 在临时工程的测试文件夹下验证。 |
| `set_pou_code` | 声明和 ST 实现写入成功 | 工具会立即保存项目。 |
| `create_property` | Property 创建成功 | 在测试 Function Block 下验证。 |
| `create_method` | Method 创建成功 | 在测试 Function Block 下验证。 |
| `create_dut` | Structure DUT 创建成功 | 在临时工程验证。 |
| `create_gvl` | GVL 创建并写入声明成功 | 在临时工程验证。 |
| `create_folder` | 项目文件夹创建成功 | 后续重命名和子对象创建正常。 |
| `delete_object` | 测试 DUT 删除成功 | 仅删除本轮创建的临时对象。 |
| `rename_object` | 测试文件夹重命名成功 | 项目保存正常。 |
| `get_all_pou_code` | 读取到 12 个文本对象 | 中文声明和注释完整返回，UTF-8 结果链正常。 |
| `compile_project` | 返回 95 条原始消息和 63 条诊断：26 个预编译错误、37 个警告 | 采用两阶段回调触发并采集 Build、Additional checks、Precompile 分类；26 个错误均来自未处于实际任务中的代码块，可按项目规则忽略；没有不可忽略的编译/构建错误。 |
| `get_compile_messages` | 不重新编译即可返回同一组 95/63 条缓存结果 | 只读取当前已打开项目；分类名称和中文错误文本正确，无消息与解析失败可区分。 |
| `search_code` | 返回正确的对象路径、行号和列号 | 测试符号返回 3 个预期命中；字面量模式按子串匹配。 |
| `set_simulation_mode` | 启用和退出仿真均成功 | HCP 的 `is_simulation_mode` getter 始终返回 `None`，不能用于结果验证。 |
| `connect_to_device` | 本地 Runtime 重启后连接成功，`Logged In: True` | 当前 Runtime 启用了认证，HCP 仍弹出用户名/密码窗口并需要人工输入；这属于认证集成限制，不是 watcher 故障。 |
| `get_application_state` | 正确返回 `run`、`stop` 和登录状态 | 下载、停止、启动和登出后的状态均已验证。 |
| `read_variable` | `test.b` 成功读取为 `FALSE` 和 `TRUE` | 本地 Runtime 在线验证。 |
| `write_variable` | `test.b` 强制为 `TRUE` 并读回成功 | 测试后写回 `FALSE`，再调用 `set_unforce_value` 和 `force_prepared_values` 提交解除强制。 |
| `download_to_device` | `mode=auto` 下载成功 | 直接作用于本地 `CODESYS Control Win V3 x64`；下载后应用保持 `run`。 |
| `start_stop_application` | 停止和启动均成功 | `stop` 状态已验证，最终恢复为 `run`。 |
| `disconnect_from_device` | 真实登出成功 | 登出后返回 `State: run`、`Logged In: False`。 |
| `find_references` | 返回 3 个预期引用 | 词边界验证确认旧符号为 0、新符号为 3。 |
| `rename_symbol` | dry-run 和实际替换均成功 | 声明和实现共 3 处替换，保存后验证通过。 |
| `add_library` | 使用限定占位符添加成功 | `Standard, * (System)` 成功；裸名可能无法解析。 |

## 部分可用

| 工具 | Addon 4.2.0.0 实测结果 | 不完全兼容或未完整验证的原因 |
|---|---|---|
| `shutdown_codesys` | adoption 完成后成功关闭 PID 34960，进程实际退出 | 后台 adoption 尚未完成时立即调用仍可能假成功；启动器缺少最终 PID 存活校验。测试后已重新启动单一持久化客户端。 |
| `list_project_templates` | 调用成功，返回 0 个模板 | `api_attempts=[]`、`filesystem_hits=0`；HCP 未暴露可枚举模板。 |
| `set_credentials` | 接受非空凭据并返回默认凭据设置成功 | 后续登录仍弹出认证窗口，不能自动填入用户名和密码；实际连接依赖人工输入。 |
| `list_device_repository` | 枚举到 393 个底层设备记录 | `device_id` 可见，但 `name`、`vendor`、`device_type`、`version` 等描述字段为空。 |
| `map_io_channel` | 脚本执行并准确报告测试设备路径不存在 | 当前项目没有适合的可枚举 I/O 通道，未执行真实映射。 |
| `inspect_device_node` | 读取到 `Device`、`Plc Logic` 和 `Resource Usage` | 参数数量为 0，描述器字段为空。 |
| `add_device` | 脚本执行并准确报告测试父路径不存在 | 未创建节点；设备仓库元数据不完整，无法构造完整有效请求。 |
| `set_device_parameter` | 脚本执行并准确报告测试设备路径不存在 | 当前设备没有可枚举参数，未执行真实参数写入。 |
| `monitor_variables` | `test.b` 在 250 ms/50 ms 请求中返回 4 个 `FALSE` 样本 | 内部持续 323 ms，样本时间为 0、149、157、166 ms，不满足固定 50 ms 间隔语义；核心读取有效。 |
| `create_project_archive` | 成功创建 4,673,865 字节归档 | 核心归档功能正常，但脚本会先保存当前项目，存在未充分表达的持久化副作用；测试归档已清理。 |

## 完全不可用

| 工具 | Addon 4.2.0.0 实测结果 | 不可用原因 |
|---|---|---|
| `list_project_libraries` | 返回 `No libraries found in the project` | 当前项目存在 Library Manager，且 `add_library` 已成功，结果不可信；确认是 HCP Library Manager 枚举兼容问题，而非 watcher 传输问题。 |

## 在线工具验证

在线工具使用当前 primary project 和本地 `CODESYS Control Win V3 x64` 直接测试，没有使用隔离项目或仿真 Runtime。

| 测试项 | 参数或对象 | 结果 |
|---|---|---|
| 凭据 | 当前 Runtime 用户 | `set_credentials` 返回成功，但 HCP 登录仍弹出认证窗口，需要人工填写。 |
| 网关扫描 | `Gateway-1` | 扫描到唯一节点 `DESKTOP-IAA32KD`，节点地址 `0001`；重新绑定项目 `Device` 后连接成功。 |
| 连接 | 当前项目设备 | Runtime 因授权掉线时返回明确连接失败；用户重启 Runtime 后重试成功。该失败不是 MCP 或 watcher 问题。 |
| 应用状态 | `Application` | 登录后为 `run/True`；停止后为 `stop/True`；重新启动后恢复 `run/True`。 |
| 下载 | `mode=auto` | 成功下载，应用保持运行。 |
| 读取变量 | `test.b` | `FALSE`、强制后的 `TRUE` 和恢复后的 `FALSE` 均读回成功。 |
| 写入变量 | `test.b` | 强制写入和两步解除强制成功，测试后未留下 `<Unf.>` 待提交状态。 |
| 断开 | 当前项目 | 登出成功，最终状态为 `run/False`。 |

当前 42 个 MCP 工具中没有“从设备上传项目或应用”的工具，因此不存在可执行的 upload 工具测试。

## watcher 0.5.2 结论

1. `ready.signal` 确认运行环境为 `HCPWorks3.exe HCP Works3 V1.4.0, ScriptEngine.plugin 4.2.0.0`，watcher 版本为 `0.5.2`。会话进入 `ready` 后未出现 Marshal error。
2. watcher 不创建 .NET 后台线程，也不调用 `se.system.execute_on_primary_thread()`。启动脚本在 UI 线程创建 WPF `DispatcherTimer`，以 `AppDomain` 持有引用，写入 ready 后立即返回；定时回调每次最多执行一个命令。
3. 42 个工具均通过当前 watcher 路径测试：31 个完全可用工具、10 个部分可用工具和 1 个完全不可用工具；编译工具的限制已通过分类 GUID 合并和两阶段回调采集解除。
4. watcher 0.5.2 激活后的回归没有 `Timer error`、`Marshal error` 或异常中断；UTF-8 字节结果在 `OutputCapture.write()` 边界恢复，中文编译消息不再导致序列化异常或乱码。
5. watcher 启动脚本返回后，HCP 不再长期停留在“执行脚本”状态，用户可以打开项目、修改代码和执行在线操作。单个长命令仍会在其同步回调期间暂时占用 UI 线程。
6. watcher 在首个 MCP 客户端断开后仍可被新客户端复用；同一 PID 和 session 的身份探针、定时器状态及 UI 线程号均已验证。正常 adoption 后 `shutdown_codesys` 可真实关闭进程。
7. watcher 0.4.2 的 `system.delay()` 永久循环方案已否决：该方案虽然处理消息循环，但会让 HCP 一直处于执行脚本状态，阻止正常用户操作。

## 已修复兼容性问题

1. **Addon 4.2 主线程调度**：以 UI `DispatcherTimer` 替代不可用的 `execute_on_primary_thread()` 和阻塞式永久循环。
2. **本地化 Stack empty**：同时识别英文 `Stack empty` 和中文 `堆栈为空`，在线工具通过 `ExecuteSource` 建立 executor frame。
3. **disconnect 假成功**：通过 executor 获取在线包装器、执行 logout，并验证 `is_logged_in=False` 后才返回成功。
4. **中文 Python 源码合规**：IronPython 模板保持纯 ASCII；中文内容通过 Unicode 转义进入脚本，中文写入和读回成功。
5. **解除强制提交**：`set_unforce_value` 后继续调用 `force_prepared_values()`，实际应用解除操作。
6. **持久化 session 身份验证**：采用 IPC 身份探针确认旧 session，避免仅凭可能被复用的 Windows PID 接受失效 watcher。
7. **编译消息采集与中文返回**：始终合并 Build、Additional checks、Precompile 分类 GUID，在编译回调返回后通过第二次 IPC 调用采集消息；watcher 以 UTF-8 写入结果并正确恢复字节输出。

## 主要兼容性问题

1. **Library Manager 枚举不兼容**：添加限定库成功，但库列表始终为空。
2. **设备仓库信息不完整**：仓库可以枚举，但描述字段没有映射出来，限制了 `add_device`。
3. **设备脚本 API 暴露不足**：当前设备树可遍历，但没有可枚举参数、I/O 通道和已验证的设备添加父节点。
4. **监控采样间隔不准确**：在线读取经过 `ExecuteSource`，短周期请求不能达到配置的固定间隔。
5. **凭据不能注入认证窗口**：`set_credentials` 设置成功后，HCP 登录仍需要人工填写用户名和密码。
6. **工具描述存在偏差**：`create_project_archive` 会先保存项目；`eval_python` 不预置 `scriptengine`；`launch_codesys` 不能区分新建与复用。
7. **shutdown adoption 竞态**：启动后过早调用可能假成功，缺少最终 PID 存活校验。

## 后续处理优先级

1. 保持 watcher 0.5.2 的 UI `DispatcherTimer` 调度模型；禁止恢复后台线程封送或 `system.delay()` 永久循环。
2. 修复 `set_credentials` 与 HCP 认证窗口的集成，或明确声明只设置脚本默认凭据、不能处理交互式登录。
3. 对 HCP Library Manager 对象进行实时属性审计，修复 `list_project_libraries`。
4. 补充 HCP 设备描述对象的字段映射，完善 `list_device_repository`。
5. 为 `shutdown_codesys` 增加最终 PID 存活校验，禁止进程未退出时返回成功。
6. 优化 `monitor_variables` 的 executor 使用方式，避免每个变量、每个样本单独创建执行帧。
7. 修复 HCPWorks3 的 headless Node 启动和结果通道。
8. 更新 `create_project_archive`、`launch_codesys` 和 `eval_python` 的工具描述，使其与实际行为一致。
9. 在具有可脚本化参数和 I/O 通道的专用测试项目上复测设备配置工具。
