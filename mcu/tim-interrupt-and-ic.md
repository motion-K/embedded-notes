# STM32 定时器深入与输入捕获（纯寄存器版）

> 整理日期：2026-12-13 ｜ 实测平台：STM32F103C8T6 + DS100 示波器 + `USART1` DMA

---

## 一、时钟树倍频规则与时基单元 <Badge type="tip" text="面试高频" />

### 1. 为什么 `APB1` 分频为 2 时，`TIM2/TIM3` 还是 72 MHz？

在 `SYSCLK = 72 MHz` 配置下，`APB1`（Advanced Peripheral Bus 1，高级外设总线 1）上限为 `36 MHz`，因此我们设置了 `PPRE1 = ÷2`（`PCLK1 = 36 MHz`）。

但 STM32 时钟树规定：**只要 `APB1` 预分频系数不为 `÷1`，挂在 `APB1` 上的通用定时器（`TIM2~TIM7`）输入时钟就会自动 `×2`**。

```text
SYSCLK (72 MHz) ─► AHB ÷1 (72 MHz) ─► APB1 ÷2 (PCLK1 = 36 MHz)
                                          │
                                          └─► (分频 ≠ 1，自动 ×2) ─► TIM2/3/4CLK = 72 MHz
```

::: tip 定时周期计算公式
`T_out = (PSC + 1) × (ARR + 1) / TIMxCLK`
例如 `TIM2` 产生 `500 ms` 定时中断：`7200 × 5000 / 72,000,000 = 0.5 s`，因此传入 `PSC = 7199`、`ARR = 4999`（注意 `CNT` 从 `0` 数到 `ARR` 共 `ARR + 1` 拍）。
:::

### 2. 时基单元核心寄存器与影子机制

| 寄存器 | 英文全称 | 作用 | 影子寄存器（Shadow Register） |
|---|---|---|---|
| `PSC` | Prescaler（预分频器） | 将 `TIMxCLK` 降频为 `CNT` 计数节拍 | **强制带缓冲**，必须靠更新事件 `UEV` 才生效 |
| `CNT` | Counter（计数器） | 按分频节拍递增/递减的当前计数值 | 无，硬件实时递增 |
| `ARR` | Auto-Reload Register（自动重装载寄存器） | 向上计数天花板，`CNT == ARR` 时溢出归零 | 受 `CR1.ARPE` 控制（复位默认 `0` 无缓冲） |
| `EGR` | Event Generation Register（事件产生寄存器） | **纯只写瞬时触发器**（写 `1` 触发，读永远为 `0`） | — |

::: warning 为什么动态修改 ARR 时必须开启 ARPE？
- `ARPE = 0`（默认）：新 `ARR` **直接写进影子寄存器立即生效**。假设 `CNT` 已数到 `500`，此时把 `ARR` 从 `1000` 改小成 `300`，因为硬件判断溢出是 `CNT == ARR`（不是 `>=`），`CNT` 会直接错过 `300` 一路数到 `65535 (0xFFFF)` 才溢出归零，产生极长的失控周期！
- `ARPE = 1`（Auto-Reload Preload Enable）：新 `ARR` 先在预装载寄存器排队，等本周期数完发生更新事件（`UEV`）再无缝切换。
:::

---

## 二、纯寄存器 `TIM2` 定时中断流程 <Badge type="warning" text="易错" />

### 1. 初始化关键顺序

1. 使能时钟：`RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;`
2. 写入参数：`TIM2->PSC = psc; TIM2->ARR = arr;`
3. 强制更新：`TIM2->EGR |= TIM_EGR_UG;`（把 `PSC` 立刻搬进影子寄存器并清零 `CNT`）
4. **清除副作用**：`TIM2->SR &= ~TIM_SR_UIF;`
   - 写 `UG` 时硬件会顺便把 `SR.UIF` 置 `1`，**必须在开 `UIE` 前手动写 `0` 清掉**，否则一开中断就会立刻误触发一次。
5. 开中断并启动：`TIM2->DIER |= TIM_DIER_UIE;` → 配置 `NVIC` → `TIM2->CR1 |= TIM_CR1_CEN;`

### 2. 中断服务函数 `TIM2_IRQHandler` 易错点

- **位运算优先级**：必须写 `if ((TIM2->SR & TIM_SR_UIF) != 0U)`（`!=` 优先级高于 `&`，不加括号会出 Bug）。
- **必须清零 `UIF`**：`TIM2->SR` 标志位为 `rc_w0`（软件写 `0` 清零，写 `1` 无效），不清零会导致退出后立刻重复进中断、卡死主循环。

::: details 展开查看：纯寄存器 TIM2 500ms 定时中断代码
```c
void My_TIM2_Init(uint16_t psc, uint16_t arr) {
  RCC->APB1ENR |= RCC_APB1ENR_TIM2EN;
  TIM2->PSC = psc;
  TIM2->ARR = arr;
  TIM2->EGR |= TIM_EGR_UG;        // 刷新 PSC 到影子寄存器
  TIM2->SR &= ~TIM_SR_UIF;        // 清除 UG 产生的更新标志
  TIM2->DIER |= TIM_DIER_UIE;     // 使能更新中断
  NVIC_SetPriority(TIM2_IRQn, NVIC_EncodePriority(NVIC_GetPriorityGrouping(), 3, 1));
  NVIC_EnableIRQ(TIM2_IRQn);
  TIM2->CR1 |= TIM_CR1_CEN;       // 启动计数器
}

void TIM2_IRQHandler(void) {
  if ((TIM2->SR & TIM_SR_UIF) != 0U) {
    TIM2->SR &= ~TIM_SR_UIF;
    GPIOA->ODR ^= GPIO_ODR_ODR1;  // 500ms 翻转一次 -> 1.00 Hz 方波
  }
}
```
:::

---

## 三、输入捕获（Input Capture, `IC`）原理与实战 <Badge type="tip" text="核心" />

::: info 什么是输入捕获
`CNT` 就像赛跑场上走动的秒表，输入捕获就是终点线的高速摄影机：外部引脚出现上升沿/下降沿的瞬间，硬件在**不经过 CPU** 的情况下把当前 `CNT` 值锁存进 **`CCR`（Capture/Compare Register，捕获/比较寄存器）**，CPU 事后读取即可。
:::

### 1. 工程对比：输入捕获（`IC`）vs 外部中断（`EXTI`）

| 对比维度 | 定时器输入捕获（`IC`） | 外部中断（`EXTI`）+ 软件读时间 |
|---|---|---|
| **锁存机制** | 边沿瞬间**硬件先锁存 `CCR`，CPU 后取数** | 先触发 CPU 压栈进中断，再由软件去读当前时间 |
| **抗干扰/精度** | 不受中断响应延迟和抢占影响，微秒级高精度 | 压栈耗时 + **高优先级中断抢占**带来不可控抖动（Jitter） |
| **适用场景** | 脉冲测宽、测频、超声波测距、红外解码 | 按键检测、低速状态通知 |

### 2. `TIM3_CH1`（`PA6`）硬件配置要点

- **GPIO 配置**：`PA6` 设为浮空输入（`0x4U`）或下拉输入（`0x8U`）。
- **`CCMR1`（捕获/比较模式寄存器 1）**：`CC1S[1:0] = 01`，将通道 1 设为输入并映射到 `TI1`（`PA6`）。
- **`CCER`（捕获/比较使能寄存器）**：`CC1E = 1` 打开通道 1，`CC1P = 0` 抓上升沿 / `CC1P = 1` 抓下降沿。
- **`CCR1`**：读取 `TIM3->CCR1` 会**自动清零** `TIM3->SR.CC1IF` 标志位。

### 3. 不清零 `CNT` 测脉宽 & 超长脉宽处理

1. **常规脉宽（`< 65535 ticks`）**：上升沿读 `t_rise` 后翻转 `CC1P = 1`；下降沿读 `t_fall` 后翻回 `CC1P = 0`。利用 `uint16_t` 无符号回绕减法 `pulse_ticks = (uint16_t)(t_fall - t_rise)`，即使中间 `CNT` 从 `65535` 溢出回 `0` 一次结果依然准确，且不打乱多通道共用的 `CNT`。
2. **超长脉宽（`> 65535 ticks`）**：同时开启 `UIE` 更新中断，上升沿清零 `overflow_cnt = 0`，每次溢出 `overflow_cnt++`，最终总拍数为：
   `total_ticks = overflow_cnt × 65536 + t_fall - t_rise`

::: details 展开查看：TIM3_CH1 输入捕获测高电平脉宽代码
```c
volatile uint16_t t_rise = 0;
volatile uint16_t t_fall = 0;
volatile uint16_t pulse_ticks = 0;
volatile uint8_t cap_done = 0;

void My_TIM3_Init(uint16_t psc, uint16_t arr) {
  RCC->APB1ENR |= RCC_APB1ENR_TIM3EN;
  RCC->APB2ENR |= RCC_APB2ENR_IOPAEN;
  GPIOA->CRL &= ~(0xFU << 24);
  GPIOA->CRL |= 0x8U << 24;        // PA6 下拉输入
  TIM3->PSC = psc;
  TIM3->ARR = arr;
  TIM3->EGR |= TIM_EGR_UG;
  TIM3->SR &= ~TIM_SR_UIF;
  TIM3->CCMR1 &= ~(0x3U << 0);
  TIM3->CCMR1 |= 0x1U << 0;        // CC1S = 01，映射 TI1
  TIM3->CCER &= ~(0x3U << 0);
  TIM3->CCER |= 0x1U << 0;         // CC1P = 0 上升沿，CC1E = 1 使能
  TIM3->DIER |= TIM_DIER_CC1IE;
  NVIC_SetPriority(TIM3_IRQn, NVIC_EncodePriority(NVIC_GetPriorityGrouping(), 3, 0));
  NVIC_EnableIRQ(TIM3_IRQn);
  TIM3->CR1 |= TIM_CR1_CEN;
}

void TIM3_IRQHandler(void) {
  if ((TIM3->SR & TIM_SR_CC1IF) != 0U) {
    if ((TIM3->CCER & TIM_CCER_CC1P) == 0U) {
      t_rise = (uint16_t)TIM3->CCR1;
      TIM3->CCER |= TIM_CCER_CC1P;   // 切为下降沿捕获
    } else {
      t_fall = (uint16_t)TIM3->CCR1;
      pulse_ticks = (uint16_t)(t_fall - t_rise);
      TIM3->CCER &= ~TIM_CCER_CC1P;  // 切回上升沿捕获
      cap_done = 1;
    }
  }
}
```
:::

---

## 四、扩展进阶：定时器的其他常用硬件模式 <Badge type="info" text="扩展" />

| 硬件模式 | 核心机制 | 典型应用场景 |
|---|---|---|
| **PWM 输入模式** | `TI1` 同时连 `IC1`（上升沿清零 `CNT` 测周期）与 `IC2`（下降沿测高电平），全硬件完成 | 遥控接收机脉冲解析、同时测频率与占空比 |
| **主从级联模式** | Master 定时器溢出通过 `TRGO` 驱动 Slave 定时器计数，零 CPU 干预扩成 32 位 | 超长周期精准计时、多通道同步触发 |
| **编码器接口模式** | 硬件直接接电机 A/B 相正交脉冲，自动识别转向并增减 `CNT` | 电机转速与位置闭环控制（PID） |

---

## 五、实测记录（2026-12-13）

- **`TIM2` 示波器实测**：DS100 探头接 `PA1`（LED 两端），测得 `X2-1 = 500 ms`、`Freq = 1.00 Hz`、`Y2-1 = 2.39 V`（LED 正向压降）。
- **`TIM3` 串口自环实测**：杜邦线将 `PA1` 接入 `PA6`，通过 `My_USART1_SendDMA()` 在 XCOM 稳定输出 `pulse: 5000 ticks (500 ms)`。
