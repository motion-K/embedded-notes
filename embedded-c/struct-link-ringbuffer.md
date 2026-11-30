# 结构体位域、编译四阶段、链接脚本与环形缓冲区

::: info 本篇讲什么
总结嵌入式 C 的三个核心底层模块：`typedef` 与位域排布、GCC 编译四阶段与 STM32 `.ld` 链接脚本解析、以及串口驱动最常用的无锁环形缓冲区（Ring Buffer）实现与排错复盘。
:::

## 一、typedef 与结构体 / 位域

### 1. typedef 的嵌入式高频用法

`typedef` 在**编译阶段**为已有类型起别名，本身不占内存：

- **结构体 / 联合体别名**：`typedef union { uint8_t raw; struct { ... } bits; } reg8_u;`
	- 不加 `typedef` 写 `union { ... } reg;` 是直接定义一个全局变量 `reg`。
	- 加上 `typedef` 后 `reg8_u` 是类型图纸，可以用 `reg8_u reg;`、`reg8_u regs[4];` 反复定义变量。
- **函数指针别名**：`typedef int (*op_fn_t)(int, int);`
	- 与直接写 `int (*fn)(int, int);` 定义出来的变量类型完全等价，但 `typedef` 能大幅简化回调参数、函数指针数组声明。

```c
typedef char* pChar_t;
#define PCHAR char*

pChar_t a, b;   // a、b 都是 char*（编译期类型检查）
PCHAR   c, d;   // 展开为 char* c, d; -> d 只是 char！
```

### 2. 位域（Bit-field）用法与两大坑

在 x86 小端 MinGW/GCC 上定义 `en : 1`、`mode : 2`、`div : 5` 并写入 `0xB5`（二进制 `1011 0101`）：

- 实测结果：`sizeof = 1`，`en = 1`、`mode = 2`、`div = 22`，说明当前平台按 **LSB（低位）向 MSB（高位）** 排列位域。
- 写入越界值 `reg.bits.mode = 5`（二进制 `101`）时，高位被直接截断，保留低 2 位 `01`（`mode = 1`，`reg.raw = 179`），触发 `-Woverflow` 警告。

::: warning 位域的两大工程坑
1. **不可移植**：C 标准不规定位域的位序（LSB/MSB）和跨字节填充规则，不同编译器或大小端平台结果可能相反。
2. **不能取地址**：CPU 最小寻址单位是字节，不能对位域成员使用 `&`。跨平台通信协议或直接操作硬件寄存器更推荐**移位 + 掩码宏**。
:::

---

## 二、编译四阶段、.ld 链接脚本与 .map

### 1. 编译四阶段与 GCC 参数

| 阶段 | GCC 参数 | 输入与输出 | 核心动作 |
|---|---|---|---|
| 1. 预处理 | `gcc -E` | `.c` -> `.i` | 展开 `#include`、替换 `#define` 宏、去掉注释 |
| 2. 编译 | `gcc -S` | `.i` -> `.s` | 语法与类型检查，把 C 翻译成汇编（`-O0` / `-O2` 优化在此） |
| 3. 汇编 | `gcc -c` | `.s` -> `.o` | 汇编指令转为二进制机器码（纯二进制，文本编辑器不可读） |
| 4. 链接 | `gcc`（默认） | `.o` + 库 -> `.exe` / `.elf` | 符号解析 + 按 `.ld` 地址重定位；`"-Wl,-Map=x.map"` 生成内存地图 |

::: tip 为什么 .i 有 1000 多行，.s 却只有 100 多行？
`.i` 中 95% 是头文件里的类型别名和函数**声明**（只供编译阶段做类型检查，不生成 CPU 指令）。进入 `.s` 后，声明被编译器消化，只保留真正写了函数体的实现和用到的字符串常量。因此 `#include` 头文件本身不会让芯片 Flash 暴涨。
:::

### 2. STM32 链接脚本（STM32F103xx_FLASH.ld）关键结论

- **入口点**：`ENTRY(Reset_Handler)`。
- **内存区域**：`RAM` 起始 `0x20000000`、大小 `20K`；`FLASH` 起始 `0x08000000`（`0x8000000` 省略了高位 `0`）、大小 `64K`。
- **栈顶 `_estack` 与生长方向**：
	- `1K = 1024` 字节，`20K = 20 × 1024 = 20480 = 0x5000`，因此 `_estack = 0x20005000`（注意不要按 `20 × 1000` 误算为 `0x4E20`）。
	- Cortex-M 栈从**高地址向低地址生长**，`.data`、`.bss` 与堆从低地址向高地址生长，背靠背放置可最大化利用 RAM。
- **`.data` 的 `>RAM AT> FLASH`**：
	- `AT> FLASH` 是加载地址（LMA），把初值永久保存在掉电不丢失的 Flash 中。
	- `>RAM` 是运行地址（VMA），运行时变量必须放在 RAM 中读写。上电后 `Reset_Handler` 会在进入 `main()` 前自动把 `.data` 从 Flash 拷贝到 RAM，并把 `.bss` 清零。

---

## 三、环形缓冲区（Ring Buffer / FIFO）

### 1. 牺牲 1 字节法与下标回绕

用固定数组首尾相连，写下标 `head` 和读下标 `tail` 按 `(idx + 1) % RB_SIZE` 回绕移动，避免出队时整体搬移数据（若 `RB_SIZE` 为 2 的幂，可优化为 `& (RB_SIZE - 1)`）。

- **判空**：`rb->head == rb->tail`
- **判满**：`(rb->head + 1) % RB_SIZE == rb->tail`（留 1 格空位不写，实际容量 `RB_SIZE - 1`）
- **并发优势**：单生产者-单消费者模型下（中断只写 `head`、主循环只读 `tail`），**无需关中断**即可安全使用。

::: details 点击展开：环形缓冲区核心实现与回绕测试
```c
#define RB_SIZE 8

typedef struct {
    uint8_t buf[RB_SIZE];
    volatile uint16_t head;
    volatile uint16_t tail;
} ring_buf_t;

bool rb_is_empty(const ring_buf_t *rb) {
    return (rb == NULL) ? true : (rb->head == rb->tail);
}

bool rb_is_full(const ring_buf_t *rb) {
    return (rb == NULL) ? false : (((rb->head + 1) % RB_SIZE) == rb->tail);
}

int rb_push(ring_buf_t *rb, uint8_t data) {
    if (rb == NULL || rb_is_full(rb)) {
        return -1;
    }
    rb->buf[rb->head] = data;
    rb->head = (rb->head + 1) % RB_SIZE;
    return 0;
}

int rb_pop(ring_buf_t *rb, uint8_t *out) {
    if (rb == NULL || out == NULL || rb_is_empty(rb)) {
        return -1;
    }
    *out = rb->buf[rb->tail];
    rb->tail = (rb->tail + 1) % RB_SIZE;
    return 0;
}
```
:::

### 2. 排错与工程习惯复盘

- **C 语言布尔判断坑**：C 语言中**只有 `0` 为假，所有非 `0` 值（包括 `-1`）在 `if` 中都为真**。判断函数返回错误码时必须显式写 `== 0` 或 `< 0`，不能直接 `if (rb_push(...))`。
- **完整判空（Early Return）**：`rb_pop(rb, out)` 不仅要对 `rb` 判空，也必须对输出指针 `out` 判空，防止解引用 `NULL` 引发 HardFault。
- **底层解耦**：底层数据结构/驱动函数内部不要直接调用 `printf`，把日志打印留给上层业务。
