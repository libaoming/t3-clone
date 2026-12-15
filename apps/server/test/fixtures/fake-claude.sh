#!/bin/sh
# 假的 claude CLI：输出一段文本后挂起，不产生真实调用。
# 故意留下两个后代进程，模拟正在执行的工具：一个占着 stdout，一个不占。
sleep 30 &
echo $! >> "$FAKE_CLAUDE_PIDS"
sleep 30 >/dev/null 2>&1 &
echo $! >> "$FAKE_CLAUDE_PIDS"
echo '{"type":"system","subtype":"init","session_id":"fake-session","model":"fake-model"}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"partial work"}}}'
wait
