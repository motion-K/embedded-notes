# DMA 原理与串口全双工收发

::: info 本篇讲什么
总结 STM32F103 `DMA`（Direct Memory Access，直接内存访问）的硬件架构、总线仲裁、工作模式与防踩踏设计，并结合纯寄存器 `USART1` 全双工异步收发（`DMA1_Channel5 + IDLE` 不定长接收 + `DMA1_Channel4 + TCIF4` 异步发送），梳理数据从 `DR` 进出的逐拍寄存器变化。
:::

## 一、DMA 底层硬件架构与总线仲裁

### 1. 为什么需要 DMA

在普通的 `RXNE`（Receive Data Register Not Empty，接收数据寄存器非空）中断模式下，每收到 1 字节都要触发 `NVIC`（Nested Vectored Interrupt Controller，嵌套向量中断控制器），CPU 必须压栈、进中断搬运 1 字节再出栈。高波特率下不仅上下文切换开销大，还容易触发 `ORE`（Overrun Error，过载错误）。

**DMA 的核心思想**：把“高频的字节级搬运”交给 DMA 硬件在后台静默完成，把“低频的整帧打包通知”留给最后 1 次中断，CPU 几乎零干预。

### 2. 总线矩阵与两层仲裁机制

- **Bus Matrix（总线矩阵）**：芯片内部的高速立交桥，连接 Master（主设备：CPU、DMA1 等）与 Slave（从设备：Flash、SRAM、APB1/APB2 外设）。访问不同从设备时完全并行。
- **Arbiter（仲裁器）**：当多个请求撞车时决定通行顺序，分两层：

| 仲裁层级 | 裁决规则 | 工程影响 |
|---|---|---|
| DMA 内部通道间 | 先比软件优先级 `PL`（`00` Low ~ `11` Very High）；相同时**通道号越小优先级越高**（如 `Channel 4` 优先于 `Channel 5`） | 同一时刻一个 DMA 控制器只服务一个通道 |
| DMA 与 CPU 之间 | 访问不同从设备（如 CPU 取 Flash 指令、DMA 写 SRAM）时**零冲突并行**；同抢同一块 SRAM 时仲裁器保证 **CPU 至少获得一半带宽** | DMA 不会把 CPU 饿死 |

---

## 二、Normal vs Circular 模式与数据踩踏防范

### 1. 两种搬运模式对比

由 `DMA_CCRx`（Channel Configuration Register，通道配置寄存器）的 Bit 5 `CIRC`（Circular mode，循环模式）控制：

| 对比维度 | Normal 模式（`CIRC = 0`） | Circular 模式（`CIRC = 1`） |
|---|---|---|
| 计数归零行为 | `CNDTR`（传输数据量寄存器）减到 `0` 后停止搬运 | `CNDTR` 减到 `0` 后硬件自动重装初值并回到首地址无限循环 |
| 是否需要软件重装 | 需要：先清 `EN=0` → 写 `CNDTR` → 再置 `EN=1` | 不需要，硬件自己在后台循环 |
| 典型场景 | **单次定长发送**（如 `UART TX` 发一帧报文） | **连续数据流接收**（如 `ADC` 多通道采样、环形接收） |

### 2. 单缓冲区踩踏隐患与 Ping-Pong 双缓冲

如果在 `USART1` `IDLE`（空闲中断）里只用单个 `dma_rx_buf`，重装 `CNDTR` 并重启 `Channel 5` 后才让 `main()` 去读数据：当 `main()` 解析一帧需要 `10 ms` 而传感器每 `5 ms` 发一帧时，新帧会直接覆盖 `dma_rx_buf` 的前半段，造成**数据撕裂（踩踏）**。

::: tip 工业级解决方案：Ping-Pong 双缓冲
准备两个数组 `buf[0][64]` 与 `buf[1][64]` 以及切换索引 `active_idx = 0`。

1. **初始态**：`DMA1_Channel5->CMAR = (uint32_t)buf[0]`，`CNDTR = 64`。
2. **第 1 帧 `"AAA"` 到达**：DMA 写入 `buf[0][0..2]`，总线安静触发 `IDLE` 中断。
3. **中断内切换**：读 `SR` 再读 `DR` 清 `IDLE` → 关 `EN` → 算出 `rx_len = 3` 并标记“待处理缓冲为 `buf[0]`” → 执行 `active_idx ^= 1` 将 `CMAR` 切为 `buf[1]`、重装 `CNDTR = 64` → 开 `EN` 退出。
4. **并发隔离**：接下来 `main()` 慢悠悠解析 `buf[0]` 的同时，第 2 帧 `"BBB"` 会被 DMA 写进 `buf[1]`，两块内存**物理隔离**，彻底杜绝踩踏。
:::

---

## 三、从 DR 出发：逐拍跟踪全双工 DMA 寄存器变化

STM32F103 的 `USART1->DR`（Data Register，数据寄存器）在硬件内部物理分离为 **`TDR`（发送数据寄存器，只写）** 与 **`RDR`（接收数据寄存器，只读）**，因此 `DMA1_Channel4` 写 `DR` 与 `DMA1_Channel5` 读 `DR` 可全双工同时工作，互不冲突。

### 1. 不定长接收全流程（`DMA1_Channel5 + IDLE`）

1. **初始配置**：`USART1->CR1` 开 `UE` / `RE` / `IDLEIE`（不开 `RXNEIE`）；`USART1->CR3` 开 `DMAR`；`Channel 5` 配 `DIR=0`（外设到内存）、`MINC=1`、`CNDTR = 64`、`EN=1`。
2. **字节到达**：移位寄存器收齐 1 字节放入 `RDR` → `USART1->SR.RXNE`（Bit 5）置 `1` → 因开了 `DMAR`，向 `DMA1_Channel5` 发出 **DMA Request**（不走 `NVIC`）→ DMA 读取 `USART1->DR` 顺手把 `RXNE` 清回 `0` → 写入 SRAM 并使 `CNDTR` 减 `1`。
3. **帧尾空闲通知**：总线安静超过 1 字节时间 → `USART1->SR.IDLE`（Bit 4）置 `1` → 触发 `USART1_IRQHandler()` → 先读 `SR` 再读 `DR` 清掉 `IDLE` → 关 `EN`（解锁 `CNDTR` 只读保护）→ 计算 `rx_len = 64 - CNDTR` → 重装 `CNDTR` 并重开 `EN`。

### 2. 异步发送全流程（`DMA1_Channel4 + TCIF4`）

1. **初始配置**：`USART1->CR1` 开 `TE`；`USART1->CR3` 开 `DMAT`；`Channel 4` 配 `DIR=1`（内存到外设）、`MINC=1`、`TCIE=1`（传输完成中断使能），**初始化时保持 `EN=0`**，并使能 `NVIC` 的 `DMA1_Channel4_IRQn`。
2. **启动发送**：检查 `buf != NULL && len > 0`（防止 `len == 0` 置位 `tx_busy = 1` 后硬件不启动也不触发 `TCIF4` 导致永久死锁）→ 等待 `while (tx_busy)` → 置 `tx_busy = 1` → 填 `CMAR` 与 `CNDTR` → 置 `EN=1`。
3. **硬件流水线搬运**：因 `USART1->SR.TXE`（Bit 7）初始为 `1`，`EN=1` 后立即触发 DMA Request → DMA 写入 `TDR`（硬件清 `TXE=0`、`CNDTR` 减 `1`）→ `TDR` 转入移位寄存器后 `TXE` 再变 `1` 触发下一字节。
4. **搬完通知与清标志**：最后一个字节写入 `DR` 使 `CNDTR` 归零 → `DMA1->ISR.TCIF4`（Bit 13）置 `1` → 进 `DMA1_Channel4_IRQHandler()` → 写 **`DMA1->IFCR = DMA_IFCR_CTCIF4`** 清标志（`ISR` 只读，必须写 `IFCR` 对应位为 `1` 清零）→ 置 `tx_busy = 0`。

::: warning TXE vs TC：连续发送与半双工 RS485 的本质区别
`USART1` 发送端是**两级流水线**：`TDR`（缓冲室） → 发送移位寄存器（正在 `PA9` 上往外推 bit）。

- **`TCIF4` 置位时发生了什么**：只代表最后一个字节刚刚被 DMA 放进 `TDR`，此时 `PA9` 引脚上还在往外吐最后几个 bit。
- **为什么连续调用 `My_USART1_SendDMA` 不用等 `TC`**：下一包 DMA 启动后会自己盯着 `USART1->SR.TXE`（Bit 7），等 `TDR` 空了才写下一个字节，硬件自动用 `TXE` 做流控，不会冲掉正在移位的字节。
- **`USART1->SR.TC`（Bit 6，Transmission Complete）何时变化**：当写 `DR` 开始发送后 `TC = 0`；只有当 **`TDR` 为空（`TXE == 1`）且移位寄存器把最后一个字节的停止位也全部推出 `PA9`** 时，硬件才把 `TC` 置 `1`（清除方式：先读 `SR` 再写 `DR`，或向 `SR` 的 `TC` 位写 `0`）。
- **RS485 半双工必等 `TC == 1`**：一旦拉低方向脚切回接收，外部驱动器会立刻切断 TX 输出，如果不等 `TC == 1`，最后一个字节会被硬生生截断。
:::

---

## 四、关键寄存器速查代码（纯寄存器参考）

::: details 点击展开：STM32F103 USART1 收发全双工 DMA 核心片段
```c
void My_DMA1_USART1_TX_init(void) {
  RCC->AHBENR |= RCC_AHBENR_DMA1EN;
  DMA1_Channel4->CCR &= ~DMA_CCR_EN;
  DMA1_Channel4->CPAR = (uint32_t)&USART1->DR;
  DMA1_Channel4->CCR |= DMA_CCR_DIR | DMA_CCR_MINC | DMA_CCR_TCIE;
  NVIC_SetPriority(DMA1_Channel4_IRQn, NVIC_EncodePriority(NVIC_GetPriorityGrouping(), 2, 1));
  NVIC_EnableIRQ(DMA1_Channel4_IRQn);
}

void DMA1_Channel4_IRQHandler(void) {
  if ((DMA1->ISR & DMA_ISR_TCIF4) != 0U) {
    DMA1->IFCR = DMA_IFCR_CTCIF4;
    tx_busy = 0;
  }
}

void My_USART1_SendDMA(const uint8_t *buf, uint16_t len) {
  if (buf == NULL || len == 0U) return;
  while (tx_busy);
  tx_busy = 1;
  DMA1_Channel4->CCR &= ~DMA_CCR_EN;
  DMA1_Channel4->CMAR = (uint32_t)buf;
  DMA1_Channel4->CNDTR = (uint32_t)len;
  DMA1_Channel4->CCR |= DMA_CCR_EN;
}
```
:::

## 参考资料

- ST 官方参考手册 `RM0008`：第 13 章 DMA controller（DMA1 通道映射、仲裁与寄存器）
- ST 官方参考手册 `RM0008`：第 27 章 USART（`SR`/`DR`/`CR1`/`CR3` 标志与清零序列）
