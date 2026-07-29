# HCP Works3 工具兼容性列表

## 测试目标

`HCP Works3`是以`Codesys V3.5.17.30`为基础，二次开发的软件。

与原版Codesys无法兼容的内容列表：

- `设备组态（Network Configuration）`：设备树组件，用于配置`ModbusRTU`/`CAN`/`EtherNet`/`EtherNet/IP`/`Profinet`/`EtherCAT`网络下的设备网络拓扑。
  - `本地模块配置（Local Module Configuration）`：设备树组件，属于设备组态。用于配置本地机架上的IO模块等。
- `资源使用表（Resource Usage）`：设备树组件，用于查看`程序`/`数据`/`掉电保持`/`%M区`/`%I区`/`%Q区`的总容量、已用容量、可用容量和使用率，以及检查`%M区`/`%I区`/`%Q区`变量的冲突情况。
- FBD/LD/IL无法与原版兼容，也无法转换成PLCOpen格式的xml。
- 增加了全局`UTF-8`中文支持。

当前仓库以`Codesys V3.5.19/V3.5.20`为基础进行开发。本测试的目的是检查当前仓库对`HCP Works3 V1.4.0`的兼容情况，并作出兼容性修复。

## 测试范围

- 测试日期：2026-07-29
- HCP 配置：`HCP Works3 V1.4.0`
- MCP 模式：`persistent`
- MCP 工具数：41
- 测试项目：`D:\WorkSpace\Code\Codesys\002-TestV17\soft_plc_v17\soft_plc_v17.project`
- 在线目标： `CODESYS Control Win V3 x64`
- 测试方式：只读工具在当前项目执行；大部分离线写入工具在项目副本执行；中文 POU 回归在当前测试项目登出后执行并清理；在线工具经用户明确批准后直接作用于本地 Runtime。

本文档只说明上述 HCP 配置、项目和设备树下的实测结果。依赖具体设备描述文件、现场总线节点或 PLC Runtime 的工具，不应直接外推到其他 HCP 项目。

## 判定标准

- **完全可用**：核心功能经过真实调用，结果与工具目标一致。
- **部分可用**：工具可以调用，但返回内容不完整、存在兼容性限制，或因破坏性和持久化副作用只完成了安全范围内的验证。
- **完全不可用**：在当前 HCP 环境中稳定失败，或被已确认不可用的在线连接前置能力阻塞。

## 汇总

| 兼容性 | 数量 |
|---|---:|
| 完全可用 | 28 |
| 部分可用 | 12 |
| 完全不可用 | 1 |
| 合计 | 41 |

## 在线工具复测

在线工具使用当前 primary project 和已配置的本地 `CODESYS Control Win V3 x64` 直接复测，没有切换隔离项目，也没有启用仿真模式。

| 测试项 | 参数或对象 | 结果 |
|---|---|---|
| 编译 | 当前测试项目 | 成功触发，但编译消息 API 仍返回空。 |
| 连接 | 当前已配置网关和节点地址 | 成功，`Logged In: True`。 |
| 应用状态 | `Application` | 成功读取 `State: run` 和 `Logged In: True`。 |
| 下载 | `mode=auto` | 成功下载到本地 Runtime。 |
| 启停 | `stop` 后 `start` | 停止后状态为 `stop`；重新启动后恢复为 `run`。 |
| 读取变量 | `GVL.SystemError`、`test.b` | 成功；`test.b = FALSE`。 |
| 写入变量 | `test.b` | 成功强制为 `TRUE` 并读回；随后恢复 `FALSE`，以 `set_unforce_value` + `force_prepared_values` 提交解除强制。 |
| 变量监控 | `test.b`，250 ms/50 ms | 返回有效 `FALSE` 样本，但 executor 开销使实际单次采样约 453 ms，只得到 1 个样本。 |
| 断开 | 当前项目 | 新构建客户端实测断开后 `Logged In: False`；重新连接后恢复 `run/True`。 |
| 中文 POU | `MCP_Unicode_Audit` | 创建、写入中文注释、读回确认和删除均成功。 |

当前 41 个 MCP 工具中没有“从设备上传项目/应用”的工具，因此不存在可执行的 upload 工具测试。

## 完全可用

| 工具 | 实测结果 | 备注 |
|---|---|---|
| `launch_codesys` | 调用成功，未创建额外进程 | 已运行时仍返回“launched successfully”，文案不准确，但幂等行为正常。 |
| `eval_python` | IronPython 代码执行成功 | 需要显式执行 `import scriptengine`；工具描述所称预置 `scriptengine` 全局变量与实测不符。 |
| `get_codesys_status` | 返回 `ready`、模式、PID 和会话 ID | 持久化会话状态正常。 |
| `open_project` | 隔离项目成功打开 | HCP 只允许一个 primary project；必须先关闭当前 primary project。 |
| `create_project` | 从指定 `.project` 模板创建、打开并保存新项目 | 文件模板模式通过。注册模板名称模式未覆盖。 |
| `save_project` | 项目保存成功 | 在隔离项目上验证。 |
| `create_pou` | Function Block POU 创建成功 | 在隔离项目的 `Application` 下验证。 |
| `set_pou_code` | 声明和 ST 实现写入成功 | 工具会立即保存项目。 |
| `create_property` | Property 创建成功 | 在测试 Function Block 下验证。 |
| `create_method` | Method 创建成功 | 在测试 Function Block 下验证。 |
| `create_dut` | Structure DUT 创建成功 | 在隔离项目上验证。 |
| `create_gvl` | GVL 创建并写入声明成功 | 在隔离项目上验证。 |
| `create_folder` | 项目文件夹创建成功 | 在隔离项目上验证。 |
| `delete_object` | POU、DUT、GVL 和文件夹删除成功 | 仅删除本轮创建的测试对象。 |
| `rename_object` | 测试文件夹重命名成功 | 项目保存正常。 |
| `get_all_pou_code` | 读取到 11 个文本对象 | 中文声明和注释可完整返回，中文读取链路正常。 |
| `search_code` | 返回正确的对象路径、行号和列号 | 字面量搜索返回 3 个预期命中。 |
| `set_simulation_mode` | 启用和退出仿真均成功 | HCP 的 `is_simulation_mode` getter 返回 `None`。 |
| `connect_to_device` | 当前本地目标连接成功 | 中文 `堆栈为空` 已进入 executor fallback；连接后 `Logged In: True`。 |
| `get_application_state` | 状态读取成功 | 停止时返回 `stop`，启动后返回 `run`，登录状态正确。 |
| `read_variable` | `GVL.SystemError` 和 `test.b` 读取成功 | 本地`Runtime`在线验证。 |
| `write_variable` | `test.b` 写入和读回成功 | 工具会强制变量；解除需先 `set_unforce_value`，再以 `force_prepared_values` 提交。测试后已恢复 `FALSE` 并解除强制。 |
| `download_to_device` | `mode=auto` 下载成功 | 直接作用于本地 `CODESYS Control Win V3 x64`。 |
| `start_stop_application` | 停止和启动均成功 | `stop` 状态已验证，最终恢复为 `run`。 |
| `disconnect_from_device` | 真实登出成功 | 修复后验证断开为 `Logged In: False`；未连接时仍可安全 no-op。 |
| `find_references` | 返回 3 个预期引用 | 声明和实现中的引用位置正确。 |
| `rename_symbol` | dry-run 和实际替换均成功 | 3 处替换成功，保存后搜索验证通过。 |
| `add_library` | 使用限定占位符添加成功 | `Standard, * (System)` 成功；裸名 `Standard` 无法解析，符合仓库已知限制。 |

## 部分可用

| 工具 | 实测结果 | 不完全兼容或未完整验证的原因 |
|---|---|---|
| `shutdown_codesys` | 工具已注册，未执行真实关闭 | 关闭操作会终止用户当前持久化 IDE 会话，可能影响未保存工作，因此本轮未做破坏性验证。 |
| `list_project_templates` | 调用成功，但返回 0 个模板 | `api_attempts` 和文件系统扫描结果均为空；当前 HCP 未暴露可枚举模板。 |
| `compile_project` | 返回“Compilation initiated” | 能触发编译，但未返回完成状态或结构化编译结果。 |
| `get_compile_messages` | 调用成功，但没有编译消息 | 工具明确提示当前 CODESYS/HCP 版本可能不提供对应消息 API。 |
| `set_credentials` | MCP 参数校验正常 | 空用户名被 Zod 正确拒绝；未知当前 PLC 凭据，未写入测试凭据，避免污染持久化会话。 |
| `list_device_repository` | 能枚举 393 个设备记录 | 除 `device_id` 外，`name`、`vendor`、`device_type`、`version` 等字段均为 `null`，无法直接为 `add_device` 提供完整参数。 |
| `map_io_channel` | 工具脚本可执行并返回明确错误 | 当前 `TestFork` 设备未暴露可枚举 I/O 通道，无法完成有效映射验证。 |
| `inspect_device_node` | 能读取设备节点和子节点 | `Device`、`Modbus_COM` 等节点可遍历，但描述器和参数列表为空。 |
| `add_device` | 能解析请求并检查父节点 | 当前现场总线父节点未暴露 `add_device` API；同时设备仓库元数据不完整，无法构造已验证的设备描述。 |
| `set_device_parameter` | 能定位设备并返回明确错误 | 当前设备没有可枚举参数，也未暴露已知参数写入 API。 |
| `monitor_variables` | 能返回有效变量样本 | `test.b` 读取正确，但请求 250 ms/50 ms 时 executor 单次开销约 453 ms，只产生 1 个样本，不满足高频采样预期。 |
| `create_project_archive` | 归档创建成功 | 工具描述称对项目只读，但脚本实际会先执行 `primary_project.save()`，会把 IDE 中的未保存修改写入原项目。 |

## 完全不可用

| 工具 | 实测结果 | 不可用原因 |
|---|---|---|
| `list_project_libraries` | 返回结果不可信 | 即使 `add_library` 已成功添加 `Standard, * (System)`，该工具仍返回“No libraries found”，说明 Library Manager 枚举实现与 HCP 不兼容。 |

## 已修复兼容性问题

1. **本地化 Stack empty**：HCP 返回中文 `堆栈为空`，旧代码只识别英文 `Stack empty`，导致 executor fallback 未执行。双语判断修复后，在线工具已通过真实 Runtime 回归。
2. **disconnect 假成功**：旧实现把创建在线包装器时的中文栈错误当作“已断开”。现在通过 executor 获取包装器、执行 logout，并验证 `is_logged_in=False` 后才返回成功。
3. **中文 Python 源码合规**：所有 IronPython 模板已恢复为无编码头的纯 ASCII；`set_pou_code` 中文内容通过 `\u`/`\U` 转义进入 Unicode literal，中文写入和读回成功。
4. **解除强制提交**：`set_unforce_value` 只暂存 `<Unf.>`；必须再调用 `force_prepared_values()` 才会应用解除操作。

## 主要兼容性问题

1. **Library Manager 枚举不兼容**：添加限定库成功，但库列表始终为空。
2. **设备仓库信息不完整**：仓库可以枚举，但描述字段没有映射出来，限制了 `add_device` 的可用性。
3. **设备脚本 API 暴露不足**：当前设备树可以遍历，但没有参数、I/O 通道和可用的 `add_device` 父节点 API。
4. **编译反馈不完整**：可以触发编译，但无法确认完成状态，也无法读取编译消息。
5. **监控采样开销较大**：每个在线读取都经过 `ExecuteSource`，短周期请求无法达到配置的采样间隔。
6. **工具描述存在副作用遗漏**：`create_project_archive` 会先保存当前项目；使用前必须按写入型操作处理。

## 后续处理优先级

1. 对 HCP Library Manager 对象进行实时属性审计，修复 `list_project_libraries`。
2. 补充 HCP 设备描述对象的字段映射，完善 `list_device_repository`。
3. 优化 `monitor_variables` 的 executor 使用方式，避免每个变量、每个样本单独创建执行帧。
4. 更新 `create_project_archive`、`launch_codesys` 和 `eval_python` 的工具描述，使其与实际行为一致。
5. 在具有可脚本化参数和 I/O 通道的专用测试项目上复测设备配置工具。
