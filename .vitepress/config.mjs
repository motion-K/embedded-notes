import { defineConfig } from 'vitepress'

// https://vitepress.dev/reference/site-config
export default defineConfig({
  title: "Li",
  description: "Here is just nothing.",
  srcExclude: ["STYLE.md"],
  themeConfig: {
    // https://vitepress.dev/reference/default-theme-config
    nav: [
      { text: 'Home', link: '/' },
      { text: '笔记目录', link: '/stm32/stm32f103/OLED/oled_font' }
    ],

    sidebar: [
      /*/////////// 嵌入式 C //////////////// */
      {
        text: '嵌入式 C',
        collapsed: false,
        items: [
          { text: 'Phase 0 实战复盘', link: '/embedded-c/phase0-review' },
          { text: '指针与复杂声明', link: '/embedded-c/pointer-declarations' },
          { text: '内存布局与高频关键字', link: '/embedded-c/memory-and-keywords' },
          { text: '结构体位域、编译链接与环形缓冲', link: '/embedded-c/struct-link-ringbuffer' },
          { text: '单链表实战与指针底层心法', link: '/embedded-c/linked-list' }
        ]
      },
      /*/////////// 硬件基础 //////////////// */
      {
        text: '硬件基础',
        collapsed: false,
        items: [
          { text: 'GPIO 电平与开关驱动', link: '/hardware/gpio-switch-basics' },
          { text: '最小系统原理图与电源开关', link: '/hardware/mcu-minimal-system-and-power' }
        ]
      },
      /*/////////// 通信协议 //////////////// */
      {
        text: '通信协议与仪器',
        collapsed: false,
        items: [
          { text: 'UART 波形与示波器实操', link: '/protocol/uart-oscilloscope' }
        ]
      },
      /*/////////// 单片机  //////////////// */
      {
        text: 'STM32',
        collapsed: true,
        items: [
          { 
            text: 'STM32F103C8T6',
            collapsed: false,
            items:[
              { text: '定时器 PWM 与示波器实测', link: '/mcu/tim-pwm' },
              { text: '启动流程、内存映射与纯寄存器 GPIO', link: '/mcu/startup-gpio-register' },
              { text: 'RCC 72MHz、SysTick 与 NVIC/EXTI 中断', link: '/mcu/rcc-systick-exti' },
              { text: 'DMA 原理与串口全双工收发', link: '/mcu/dma-uart' },
              { text: '定时器深入与输入捕获', link: '/mcu/tim-interrupt-and-ic' },
              { text: 'Cortex-M3 内核与异常模型', link: '/mcu/cortex-m3-core-and-exception' },
              {
                text:'OLED',
                collapsed: true,
                items:
                [{text:'OLED字库',link:'/stm32/stm32f103/OLED/oled_font'}]
              }
            ],
          },
          { 
            text: 'STM32F407VET6', link: '/stm32/stm32f407' 
          }
        ],
      },
      /*/////////// FPGA  //////////////// */
      {
        text:'FPGA',
        collapsed: true,
        items: [
          { text: 'FPGA', link: '/FPGA' }
        ]
      },
      /*/////////// 嵌入式  //////////////// */
      {
        text:'嵌入式',
        collapsed: true,
        items: [
          { text: '嵌入式学习', link: '/嵌入式学习/单片机结构' }
        ]
      },
      /*/////////// 个人静态网页 //////////// */
      {
        text:'网页配置',
        collapsed: true,
        items: [
          { text: '网页配置', link: '/pages' }
        ]
      },
      /*////////////  PCB  ////////////*/
      {
        text:'PCB',
        collapsed: true,
        items: [
          { text: 'PCB设计', link: '/PCB/PCB布线' }
        ]
      }
    ],

    
  }
})
