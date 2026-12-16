#!/bin/sh
# 假的 codex CLI，不产生真实调用。事件格式取自 codex-cli 0.172.0 的真实输出。
# 行为由 FAKE_CODEX_MODE 决定：
#   ok（默认）  一段文字、一条成功的命令、一条失败的命令、再一段文字
#   hang        启动一个单独进程组的命令后挂起，和真 codex 一样
#   stubborn    同 hang，但都忽略 SIGTERM；命令被结束后，codex 会再启动一条新命令
#   bad-model   模型不可用
#   no-login    没登录：反复重连，不退出
#   expired     登录过期：反复重连，报错里没有 missing bearer
#   exit-error  只报了 error，没有 turn.failed 就以非零退出
#   fail-linger 报告失败后迟迟不退出
#   linger      答完以后迟迟不退出，留下一个有意放在后台的命令
#   cmd-fail    命令还没结束，回合就失败
#   usage-limit 说了一半后额度用完
#   lost-session 续接旧会话时找不到，换新会话则正常
#   start-fail  还没输出事件就失败，原因只在 stderr
#   truncated   没有收尾事件就正常退出
# 记下每轮收到的参数和提示词，以 NUL 分隔
printf '%s\0' "$*" >> "$FAKE_CLAUDE_PIDS.codex-args"
cat >> "$FAKE_CLAUDE_PIDS.prompts"
printf '\0' >> "$FAKE_CLAUDE_PIDS.prompts"

say() { echo "{\"type\":\"item.completed\",\"item\":{\"id\":\"$1\",\"type\":\"agent_message\",\"text\":\"$2\"}}"; }

case "$FAKE_CODEX_MODE $*" in
  lost-session*" resume codex-session -"*)
    echo 'Error: thread/resume: thread/resume failed: no rollout found for thread id codex-session (code -32600)' >&2
    exit 1
    ;;
  start-fail*)
    echo 'Error: something odd' >&2
    exit 1
    ;;
esac

session=codex-session
[ "$FAKE_CODEX_MODE" = lost-session ] && session=codex-session-2
echo "{\"type\":\"thread.started\",\"thread_id\":\"$session\"}"
echo '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"harmless config warning"}}'
echo '{"type":"turn.started"}'

case "$FAKE_CODEX_MODE" in
  bad-model)
    echo '{"type":"error","message":"The model '"'gpt-9.9-x'"' does not exist."}'
    echo '{"type":"turn.failed","error":{"message":"The model '"'gpt-9.9-x'"' does not exist."}}'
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
  expired)
    echo $$ >> "$FAKE_CLAUDE_PIDS"
    for i in 2 3; do
      echo '{"type":"error","message":"Reconnecting... '$i'/5 (unexpected status 401 Unauthorized: token expired)"}'
    done
    exec sleep 30
    ;;
  exit-error)
    echo '{"type":"error","message":"You have hit your usage limit."}'
    exit 1
    ;;
  fail-linger)
    echo $$ >> "$FAKE_CLAUDE_PIDS"
    say item_1 "partial work"
    echo '{"type":"turn.failed","error":{"message":"stream broke"}}'
    exec sleep 30
    ;;
  linger)
    set -m
    sleep 30 >/dev/null 2>&1 &
    echo $! >> "$FAKE_CLAUDE_PIDS"
    set +m
    echo $$ >> "$FAKE_CLAUDE_PIDS"
    # npm 安装的 codex 是外壳，真正的程序是同一进程组里的子进程
    sh -c 'trap "" TERM; while :; do sleep 1; done' >/dev/null 2>&1 &
    echo $! >> "$FAKE_CLAUDE_PIDS"
    say item_1 "all done"
    echo '{"type":"turn.completed","usage":{"input_tokens":1,"cached_input_tokens":0,"output_tokens":1}}'
    # 外壳收到 SIGTERM 就先退出，留下不理会 SIGTERM 的子进程
    wait
    ;;
  cmd-fail)
    echo '{"type":"item.started","item":{"id":"item_2","type":"command_execution","command":"date","status":"in_progress"}}'
    echo '{"type":"turn.failed","error":{"message":"stream broke"}}'
    exit 1
    ;;
  hang|stubborn)
    set -m
    if [ "$FAKE_CODEX_MODE" = stubborn ]; then
      trap '' TERM
      sh -c 'trap "" TERM; sleep 30 & echo $! >> "$FAKE_CLAUDE_PIDS"; wait' >/dev/null 2>&1 &
    else
      sleep 30 >/dev/null 2>&1 &
    fi
    cmd=$!
    set +m
    echo '{"type":"item.started","item":{"id":"item_2","type":"command_execution","command":"sleep 30","aggregated_output":"","exit_code":null,"status":"in_progress"}}'
    echo $$ >> "$FAKE_CLAUDE_PIDS"
    echo $cmd >> "$FAKE_CLAUDE_PIDS"
    # 先记下进程号再输出，测试看到文字时一定能清理
    say item_1 "partial work"
    wait
    if [ "$FAKE_CODEX_MODE" = stubborn ]; then
      # 命令被结束后不退出，还再启动一条新命令
      set -m
      sleep 30 >/dev/null 2>&1 &
      echo $! >> "$FAKE_CLAUDE_PIDS"
      set +m
      say item_9 "after stop"
      wait
    fi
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
