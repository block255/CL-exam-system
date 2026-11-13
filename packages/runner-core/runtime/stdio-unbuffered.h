/* 编译期注入的 prelude：把 stdout/stderr 关成无缓冲。
 *
 * 为什么：学生程序的输出接在管道上时，MSVCRT/UCRT 会把流设成**全缓冲**，
 * printf("请输入：") 要等进程退出才出现，交互式题目看起来就是卡住不动。
 *
 * 实测（gcc 16.2.0 UCRT）：不加 → 进程退出那一刻才吐出全部输出；
 * 加 → 0.5 s 内首批字节就到。详见 notes/design/架构方案.md §10.5。
 *
 * 只在构造函数里设一次；学生自己调 setvbuf 会覆盖本设置（以学生代码为准）。
 */
#ifndef HUST_EXAM_STDIO_UNBUFFERED
#define HUST_EXAM_STDIO_UNBUFFERED

#include <stdio.h>

__attribute__((constructor)) static void hust_exam_stdio_unbuffered(void)
{
    setvbuf(stdout, NULL, _IONBF, 0);
    setvbuf(stderr, NULL, _IONBF, 0);
}

#endif
