# STM32 启动流程、4GB 内存映射与纯寄存器 GPIO

::: info 本篇讲什么
梳理 STM32F103 从上电复位到进入 `main()` 的底层启动流程、ARM Cortex-M3 的 4GB 统一编址（MMIO）与 Boot 地址别名映射，以及脱离 HAL 库用纯寄存器（`RCC`、`CRL`、`BSRR`）控制 GPIO 点灯的核心原理。
:::

## 一、上电启动流程（`startup_stm32f103xb.s`）

STM32 上电后并非直接执行 `main()`，而是先由硬件和启动汇编完成基础环境搭建：

1. **硬件取栈顶与复位入口**：CPU 从 `0x0000_0000` 读取第 0 项 `_estack` 装入主栈指针 `MSP`（Main Stack Pointer），再从 `0x0000_0004` 读取第 1 项 `Reset_Handler` 地址并跳转。
2. **执行 `Reset_Handler`**：
	- 调用 `SystemInit()`（初始化基本时钟/向量表偏移）；
	- 将 `.data` 段的初始值从 Flash 复制到 SRAM；
	- 将 `.bss` 段在 SRAM 中全部清零；
	- 调用 `__libc_init_array`（C/C++ 全局构造初始化）；
	- 跳转到 `main()`。

::: tip 向量表的 `.weak` 与 `Default_Handler`
启动文件里的所有中断服务函数（如 `EXTI0_IRQHandler`）都用 `.weak` 声明并默认指向 `Default_Handler`（死循环）。只要你在 C 代码里写了同名函数，链接器就会自动用你的实现覆盖默认死循环。
:::

## 二、4GB 内存映射与 Boot 别名机制

ARM Cortex-M3 采用 **统一编址（MMIO，Memory-Mapped I/O）**，CPU 用同一套 `0x0000_0000` ~ `0xFFFF_FFFF`（4 GB）地址空间访问程序、内存和外设：

| 起始地址 | 区域 | 说明 |
|---|---|---|
| `0x0000_0000` | Boot 别名区 | 由 `BOOT1/BOOT0` 引脚决定映射到 Flash、系统存储器或 SRAM |
| `0x0800_0000` | Flash（主闪存） | 存放代码 `.text`、只读常量 `.rodata` 与 `.data` 初值（128 MB 译码边界） |
| `0x2000_0000` | SRAM（运行内存） | 存放 `.data`、`.bss`、堆（Heap）和栈（Stack） |
| `0x4000_0000` | 片上外设（APB1/APB2/AHB） | `GPIO`、`RCC`、`TIM`、`USART` 等控制寄存器 |
| `0xE000_0000` | 内核私有外设 | `SysTick`、`NVIC`、`SCB` 等 ARM 内核组件 |

::: info 为什么向量表既在 `0x0800_0000` 又在 `0x0000_0000`
Cortex-M3 硬件固定上电从 `0x0000_0000` 取栈顶和复位地址，而 ST 把内部 Flash 放在 `0x0800_0000`。当 `BOOT0 = 0`（从主 Flash 启动）时，芯片内部译码电路把 `0x0800_0000` **别名映射（Alias）** 到 `0x0000_0000`，让两者指向同一块物理 Flash。
:::

## 三、RCC 时钟门控与纯寄存器 GPIO 控制

### 1. 为什么外设必须先开 RCC 时钟
STM32 所有片上外设默认处于**时钟关闭**状态以降低动态功耗。在读写 `GPIOA` 寄存器之前，必须先在 `RCC->APB2ENR`（APB2 Peripheral Clock Enable Register，APB2 外设时钟使能寄存器）打开对应时钟门控位。

### 2. GPIO 方向/模式（`CRL` / `CRH`）与原子输出（`BSRR`）
- **`CRL`（端口配置低寄存器，Pin 0~7）与 `CRH`（Pin 8~15）**：每个引脚占 4 位（高 2 位 `CNF` 管模式，低 2 位 `MODE` 管方向与速度）。修改多 bit 字段前**必须先用掩码 `&=` 清零，再 `|=` 置位**。
- **`BSRR`（Bit Set/Reset Register，位设置/清除寄存器）**：
	- 低 16 位（Bit 0~15）写 `1` 将对应引脚置高（`SET`）；
	- 高 16 位（Bit 16~31）写 `1` 将对应引脚拉低（`RESET`）；
	- 写 `0` 无任何效果，因此属于**只写脉冲触发**，**直接用 `=` 赋值即可实现单指令原子翻转**，无需读-改-写，不会被中断打断。

```c
/* 开启 GPIOA 时钟（APB2ENR Bit 2） */
RCC->APB2ENR |= (1U << 2);

/* 配置 PA1 为推挽输出，最大速度 2 MHz（MODE1=10, CNF1=00 -> 0x2） */
GPIOA->CRL &= ~(0xFU << 4);
GPIOA->CRL |=  (0x2U << 4);

/* 原子操作拉高 / 拉低 PA1 */
GPIOA->BSRR = (1U << 1);         // PA1 = 1
GPIOA->BSRR = (1U << (16 + 1));  // PA1 = 0
```

::: warning 位运算常量必须加 `U` 后缀
做左移操作时建议统一使用 `1U << n` 或 `0xFU << n`。有符号整型 `1 << 31` 在 C 语言中属于未定义行为（UB），加上 `U` 后缀按无符号移位可彻底避免隐患。
:::
