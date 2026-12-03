# 单链表实战与指针底层心法

## 一、单链表核心结构与二级指针

在数组中，元素在内存中**连续存放**；而在**单链表（Singly Linked List）**中，每个节点分散存放，靠节点内部的 `next` 指针串联起来：

```c
typedef struct Node {
    int val;
    struct Node *next;
} Node;
```

::: info 什么时候传一级指针，什么时候传二级指针
核心判断标准只有一条：**函数内部需不需要修改调用者手里那个 `head` 指针本身？**
:::

| 函数 | 传参 | 原因 |
|---|---|---|
| `list_print(const Node *head)` | 一级指针 | 只遍历读取节点，不改外部 `head` 的指向 |
| `list_push_front(Node **head, int val)` | 二级指针 | 新节点变成第一个节点，必须改写外部 `head` |
| `list_push_back(Node **head, int val)` | 二级指针 | 当原链表为空（`*head == NULL`）时，需修改外部 `head` |
| `list_delete_val(Node **head, int val)` | 二级指针 | 当被删的是头节点时，需把外部 `head` 改指第二个节点 |
| `list_reverse(Node **head)` | 二级指针 | 反转后原来的尾节点变成新头节点，必须更新外部 `head` |
| `list_free_all(Node **head)` | 二级指针 | 释放完所有节点后，必须执行 `*head = NULL;` 防止悬空指针 |

---

## 二、最容易踩的 4 个底层坑

### 1. 指针变量是“遥控器”，不是节点本身

假设堆上有三个节点：
- 节点 A（`0x100`）：`{ val = 5,  next = 0x200 }`
- 节点 B（`0x200`）：`{ val = 10, next = 0x300 }`
- 节点 C（`0x300`）：`{ val = 20, next = NULL  }`

函数栈上的局部指针 `pre = 0x100`、`current = 0x200` 只是**存放地址的临时变量**：
- 写 `pre = current->next;`：只是把栈上变量 `pre` 改成了 `0x300`，**堆上 `0x100` 处的节点 A 里面的 `next` 依然是 `0x200`**，链表根本没删掉节点 B。
- 写 `pre->next = current->next;`：才是顺着 `0x100` 找到节点 A，把节点 A 内部的 `next` 真正改写为 `0x300`。

::: tip 黄金口诀
`ptr = ...` 只是挪动自己的观察游标；想改变链表连接关系，必须修改 **`节点->next`**（或通过二级指针修改 **`*head`**）。
:::

### 2. 尾插法循环条件：`current->next != NULL` vs `current != NULL`

- `current = current->next;` 本质上是一次**值拷贝**：把尾节点 `next` 里的 `NULL` 复制一份给 `current` 后，两者再无关联。
- 如果写 `while (current != NULL)`，出循环时 `current` 已经变成 `NULL`，此时写 `current = new_node;` 改不到尾节点的 `next`。
- 正确做法：先判空 `*head == NULL`，再以 `while (current->next != NULL)` 停在**最后一个真实节点**上，然后 `current->next = new_node;`。
- 新节点创建后别忘**封尾**（`new_node->next = NULL;`），否则 `malloc` 内存里的随机垃圾值会导致遍历越界。

### 3. `free()` 之后不置 `NULL` 为什么有时“还能正常打印”？

::: warning 警惕 Use-After-Free（释放后使用）
`free()` 只是把内存归还给内存分配器，**通常不会立刻清零内存内容**。如果未在释放末尾加上 `*head = NULL;`，外部 `head` 就成了**悬空指针（Dangling Pointer）**。紧接着打印时若旧内存尚未被其他 `malloc` 覆盖，程序看似“正常”，实则是未定义行为（定时炸弹），一旦有后续分配或换到 MCU 上就会直接崩溃。
:::

### 4. 三指针原地反转的顺序铁律

在反转循环体中，必须先保住后继节点，再修改当前节点指针：

```c
next = current->next;   // 1. 先保存后继地址，否则下一行一改就断链
current->next = prev;   // 2. 掉头指向前一个节点
prev = current;         // 3. prev 与 current 整体后移
current = next;
```

---

## 三、工程常用统一写法

把边界判断收进 `while (current != NULL)` 主循环，可以让空链表、单节点、多节点走同一套路径，减少循环外补丁：

```c
int list_delete_val(Node **head, int val) {
    if (head == NULL || *head == NULL) return -1;
    Node *prev = NULL, *current = *head;
    while (current != NULL) {
        if (current->val == val) {
            if (prev == NULL) *head = current->next;
            else prev->next = current->next;
            free(current);
            return 0;
        }
        prev = current;
        current = current->next;
    }
    return -1;
}

void list_reverse(Node **head) {
    if (head == NULL || *head == NULL) return;
    Node *prev = NULL, *current = *head, *next = NULL;
    while (current != NULL) {
        next = current->next;
        current->next = prev;
        prev = current;
        current = next;
    }
    *head = prev;
}

void list_free_all(Node **head) {
    if (head == NULL) return;
    Node *current = *head;
    while (current != NULL) {
        Node *next = current->next;
        free(current);
        current = next;
    }
    *head = NULL;
}
```
