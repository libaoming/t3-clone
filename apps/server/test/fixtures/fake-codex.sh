#!/bin/sh
# 假的 codex CLI，不产生真实调用。事件格式取自 codex-cli 0.172.0 的真实输出。
# 行为由 FAKE_CODEX_MODE 决定：
#   ok（默认）  一段文字、一条成功的命令、一条失败的命令、再一段文字
#   hang        启动一个单独进程组的命令后挂起，和真 codex 一样
#   bad-model   模型不可用
#   no-login    没登录：反复重连，不退出
#   usage-limit 说了一半后额度用完
#   truncated   没有收尾事件就正常退出
# 记下每轮收到的参数和提示词，以 NUL 分隔
printf '%s\0' "$*" >> "$FAKE_CLAUDE_PIDS.codex-args"
cat >> "$FAKE_CLAUDE_PIDS.prompts"
printf '\0' >> "$FAKE_CLAUDE_PIDS.prompts"

say() { echo "{\"type\":\"item.completed\",\"item\":{\"id\":\"$1\",\"type\":\"agent_message\",\"text\":\"$2\"}}"; }

echo '{"type":"thread.started","thread_id":"codex-session"}'
echo '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"harmless config warning"}}'
echo '{"type":"turn.started"}'

case "$FAKE_CODEX_MODE" in
  bad-model)
    echo '{"type":"error","message":"The '"'x-model'"' model is not supported when using Codex with a ChatGPT account."}'
    echo '{"type":"turn.failed","error":{"message":"The '"'x-model'"' model is not supported when using Codex with a ChatGPT account."}}'
    exit 1
    ;;
  no-login)
    echo $$ >> "$FAKE_CLAUDE_PIDS"
    echo '{"type":"error","message":"Reconnecting... 2/5 (unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: wss://api.openai.com/v1/responses)"}'
    exec sleep 30
    ;;
  usage-limit)
    say item_1 "partial work"
    echo '{"type":"turn.failed","error":{"message":"You have hit your usage limit."}}'
    exit 1
    ;;
  truncated)
    say item_1 "partial work"
    exit 0
    ;;
  hang)
    say item_1 "partial work"
    set -m
    sleep 30 >/dev/null 2>&1 &
    cmd=$!
    set +m
    echo '{"type":"item.started","item":{"id":"item_2","type":"command_execution","command":"sleep 30","aggregated_output":"","exit_code":null,"status":"in_progress"}}'
    echo $$ >> "$FAKE_CLAUDE_PIDS"
    echo $cmd >> "$FAKE_CLAUDE_PIDS"
    wait
    ;;
  *)
    say item_1 "first"
    say item_2 "second"
    echo '{"type":"item.started","item":{"id":"item_3","type":"command_execution","command":"date","aggregated_output":"","exit_code":null,"status":"in_progress"}}'
    echo '{"type":"item.completed","item":{"id":"item_3","type":"command_execution","command":"date","aggregated_output":"Wed Dec 16","exit_code":0,"status":"completed"}}'
    echo '{"type":"item.completed","item":{"id":"item_4","type":"command_execution","command":"ls /none","aggregated_output":"No such file","exit_code":1,"status":"failed"}}'
    echo '{"type":"item.completed","item":{"id":"item_5","type":"file_change","changes":[{"path":"hello.txt","kind":"add"}],"status":"completed"}}'
    say item_6 "done"
    echo '{"type":"turn.completed","usage":{"input_tokens":1,"cached_input_tokens":0,"output_tokens":1}}'
    ;;
esac
