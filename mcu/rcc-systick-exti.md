# RCC 72MHz 时钟树、SysTick 与 NVIC/EXTI 外部中断

::: info 本篇讲什么
记录 STM32F103 脱离 HAL 库，纯寄存器完成 **8 MHz `HSE` → `PLL ×9` → 72 MHz** 时钟配置、`SysTick` 精确轮询延时，以及 **`AFIO` + `EXTI` + `NVIC` 外部中断** 完整链路与硬件现场保护原理。
:::

## 一、RCC 72 MHz 时钟树与 Flash 等待周期

### 1. 时钟通路与总线约束
`HSE`（High-Speed External，8 MHz 外部晶振）→ `PLL`（Phase-Locked Loop，锁相环 ×9）→ `SYSCLK`（System Clock，72 MHz）→ `AHB`（÷1 = 72 MHz）→ 分出 `APB2`（÷1 = 72 MHz）和 `APB1`（**硬件上限 36 MHz，必须至少 ÷2**）。

### 2. 配置 5 步铁律与 Flash 预取
STM32F103 的 Flash 最大读取速度约 24 MHz。CPU 跑 72 MHz 前，必须先在 `FLASH->ACR` 配置 **2 个等待周期**（`LATENCY = 0b010`）和**预取缓冲（`PRFTBE`）**：

- **为什么每个读 Flash 周期要等**：CPU 跑 SRAM 寄存器运算是 0 等待，但每次跨总线从 Flash 取指或读 `const` 都要等 2 个周期。
- **预取缓冲（`PRFTBE`）的作用**：Flash 数据位宽为 64 位（一次可捞回 2~4 条 Thumb-2 指令）。CPU 执行当前缓冲里的指令时，Flash 接口在后台并行预取下一批 64 位指令，顺序执行时几乎感受不到等待周期。

```c
void My_Clock_Init_72MHz(void) {
    /* 1. 开启 HSE 并等待晶振起振就绪 */
    RCC->CR |= RCC_CR_HSEON;
    while ((RCC->CR & RCC_CR_HSERDY) == 0U);

    /* 2. 配置 Flash 预取缓冲与 2 个等待周期（48~72 MHz 必需） */
    FLASH->ACR &= ~FLASH_ACR_LATENCY;
    FLASH->ACR |= FLASH_ACR_LATENCY_1;   // CMSIS 中 _1 代表 Bit 1 (0b010 = 2 WS)
    FLASH->ACR |= FLASH_ACR_PRFTBE;

    /* 3. 配置总线分频与 PLL 倍频（先清零多 bit 字段再写入） */
    RCC->CFGR &= ~(RCC_CFGR_HPRE | RCC_CFGR_PPRE2 | RCC_CFGR_PPRE1 |
                   RCC_CFGR_PLLSRC | RCC_CFGR_PLLMULL);
    RCC->CFGR |= RCC_CFGR_HPRE_DIV1;     // AHB = 72 MHz
    RCC->CFGR |= RCC_CFGR_PPRE2_DIV1;    // APB2 = 72 MHz
    RCC->CFGR |= RCC_CFGR_PPRE1_DIV2;    // APB1 = 36 MHz (<= 36 MHz)
    RCC->CFGR |= RCC_CFGR_PLLSRC;        // PLL 输入源选 HSE
    RCC->CFGR |= RCC_CFGR_PLLMULL9;      // 8 MHz * 9 = 72 MHz

    /* 4. 开启 PLL 并等待锁定 */
    RCC->CR |= RCC_CR_PLLON;
    while ((RCC->CR & RCC_CR_PLLRDY) == 0U);

    /* 5. 切换 SYSCLK 来源为 PLL 并等待切换完成 */
    RCC->CFGR &= ~RCC_CFGR_SW;
    RCC->CFGR |= RCC_CFGR_SW_PLL;
    while ((RCC->CFGR & RCC_CFGR_SWS) != RCC_CFGR_SWS_PLL);
}
```

::: warning CMSIS 宏命名陷阱
在 `stm32f103xb.h` 中，`FLASH_ACR_LATENCY_0 / _1 / _2` 指的是 `LATENCY[2:0]` 的第 0 / 1 / 2 位，而不是数值 0 / 1 / 2。2 个等待周期（`0b010`）对应的是 `FLASH_ACR_LATENCY_1`，而非 `FLASH_ACR_LATENCY_2`（`0b100`）。
:::

---

## 二、SysTick 精确轮询延时

`SysTick`（System Tick Timer，系统滴答定时器）是 Cortex-M3 内核自带的 **24 位向下计数器**（定义在 `core_cm3.h`，无需在 `RCC` 开时钟）。

- **`SysTick->LOAD`**：重装载值。72 MHz 下定时 1 ms 需数 72,000 个脉冲，因为 `N → 0` 经历 `N + 1` 个周期，所以填 `72000U - 1U`。
- **`SysTick->VAL`**：写任意值清零当前计数值与 `COUNTFLAG`，保证下一拍从 `LOAD` 满载重装，杜绝旧值残留导致第 1 ms 变短。
- **`SysTick->CTRL`**：`CLKSOURCE`（1 = 72 MHz `HCLK`，0 = `HCLK/8`）、`ENABLE`（1 = 启动）、`COUNTFLAG`（Bit 16，归零置 1，**读一次 `CTRL` 自动清零**）。

```c
void My_Delay_ms(uint32_t ms) {
    SysTick->LOAD = 72000U - 1U;
    SysTick->VAL  = 0U;
    SysTick->CTRL = SysTick_CTRL_CLKSOURCE_Msk | SysTick_CTRL_ENABLE_Msk;
    while (ms--) {
        while (!(SysTick->CTRL & SysTick_CTRL_COUNTFLAG_Msk));
    }
    SysTick->CTRL = 0U;
}
```

![DS100 实测 72 MHz SysTick 1 Hz 方波](./img/ds100-systick-72mhz-1hz.png)

*图 1：DS100 示波器实测纯寄存器 `RCC 72 MHz + My_Delay_ms(500)` 驱动 `PA1` 输出，高电平 `500 ms`、频率 `1.00 Hz`、幅值 `3.33 V`。*

---

## 三、NVIC、AFIO 与 EXTI 外部中断

### 1. 信号链路与模块分工

| 模块 | 归属 | 核心职责 |
|---|---|---|
| **`AFIO`** | ST 片上外设 | 多路选择器（MUX），决定 `PAx/PBx/PCx...` 中哪一个端口连入 `EXTIx` |
| **`EXTI`** | ST 片上外设 | 边沿检测（`FTSR`/`RTSR`）、中断屏蔽（`IMR`）与挂起标志（`PR`） |
| **`NVIC`** | ARM 内核 | 全芯片中断总调度：开关通道、抢占/子优先级仲裁、嵌套管理 |

::: info 两层不同的“共用”
1. **`AFIO->EXTICR`**：解决**同编号、不同端口**（如 `PA0` / `PB0` / `PC0`）竞争 `EXTI0` 的问题；支持 `PA` ~ `PG` 7 个端口。
2. **`EXTI9_5` / `EXTI15_10`**：解决**不同编号**共用同一个中断函数入口的问题，进函数后必须用 `if (EXTI->PR & ...)` 区分是哪条线触发。
:::

### 2. 硬件自动现场保护与向量表

- **为什么普通 C 函数就能当 `IRQHandler`**：进入中断时，Cortex-M3 硬件自动把 **`xPSR`、`PC`、`LR`、`R12`、`R3~R0`** 共 8 个 32 位寄存器（32 字节）压入栈中保存现场，退出时自动出栈恢复。
- **向量表本质**：存放在 Flash 开头（`0x0800_0000`，别名映射到 `0x0000_0000`）的 **32 位函数入口地址数组**，每个入口占 4 字节。触发中断时硬件按固定偏移直接读取函数地址塞进 `PC`，**一次跳转直达函数本体**（无需二次跳转）。

### 3. 优先级仲裁规则
- `main()` 的 `while (1)` 运行在线程模式，隐含优先级**低于所有可屏蔽中断**。
- 数值越小优先级越高：**抢占优先级高**可打断正在执行的低抢占级中断；**抢占优先级相同不能互相打断**（若同抢占级中断 B 和高抢占级中断 C 在 A 运行时同时到达，执行顺序为 `A 前半段 → C → A 后半段 → B`）。

### 4. `PB0` 下降沿外部中断实操与 `W1C` 清标志

```c
/* 初始化：PB0 上拉输入 -> AFIO 选 PB0 -> EXTI0 下降沿 -> NVIC 使能 */
RCC->APB2ENR |= RCC_APB2ENR_IOPBEN | RCC_APB2ENR_AFIOEN;
GPIOB->CRL &= ~0xFU;
GPIOB->CRL |= 0x8U;                          // CNF0=10, MODE0=00 (上拉输入)
GPIOB->ODR |= GPIO_ODR_ODR0;                 // 选择上拉

AFIO->EXTICR[0] &= ~AFIO_EXTICR1_EXTI0;
AFIO->EXTICR[0] |= AFIO_EXTICR1_EXTI0_PB;    // EXTI0 连到 PB0

EXTI->FTSR |= EXTI_FTSR_TR0;                 // 下降沿触发
EXTI->IMR  |= EXTI_IMR_MR0;                  // 取消屏蔽

NVIC_SetPriorityGrouping(5U);                // 2 位抢占 + 2 位子优先级
NVIC_SetPriority(EXTI0_IRQn, NVIC_EncodePriority(NVIC_GetPriorityGrouping(), 1, 1));
NVIC_EnableIRQ(EXTI0_IRQn);
```

```c
void EXTI0_IRQHandler(void) {
    if ((EXTI->PR & (1U << 0)) != 0U) {
        GPIOA->ODR ^= (1U << 1);             // 翻转 PA1 LED
        EXTI->PR = (1U << 0);                // W1C：写 1 清零挂起标志
    }
}
```

::: danger 中断铁律：快进快出，禁止死等延时
`EXTI->PR` 为 **W1C（Write 1 to Clear，写 1 清零）**，漏清会导致退出后立刻重入死循环；另外按键消抖**严禁**直接在 `EXTI0_IRQHandler` 里调用延时函数（会阻塞低优先级中断甚至引发 `SysTick` 死锁），工程上应在中断置标志位并放到主循环处理，或并联 `0.1 μF` 电容做硬件 RC 消抖。
:::
