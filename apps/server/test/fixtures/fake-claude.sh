#!/bin/sh
# 假的 claude CLI，不产生真实调用。行为由 FAKE_CLAUDE_MODE 决定：
#   hang（默认） 输出文本后挂起，留下两个后代：一个占着 stdout，一个不占
#   stubborn     同 hang，但忽略 SIGTERM，只能强杀
#   background   正常结束，留下一个稍后还会写 stdout 的后台进程
#   crash        输出文本后被 SIGKILL 杀死
#   silent-fail  没有任何输出就失败
#   lost-session 续接旧会话时找不到，换新会话则正常
#   crash-child  同 crash，但留下一个占着 stdout 的后代
# 记下每轮实际收到的提示词（第 2 个参数），以 NUL 分隔
printf '%s\0' "$2" >> "$FAKE_CLAUDE_PIDS.prompts"

emit() {
  echo '{"type":"system","subtype":"init","session_id":"fake-session","model":"fake-model"}'
  echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"partial work"}}}'
}

case "$FAKE_CLAUDE_MODE" in
  background)
    # 写失败就退出：管道被关掉时，有的进程收到 SIGPIPE，有的只看到写入报错
    (sleep 1; echo late && echo late && exec sleep 30) &
    echo $! >> "$FAKE_CLAUDE_PIDS"
    emit
    echo '{"type":"result","subtype":"success","result":"partial work","is_error":false}'
    exit 0
    ;;
  crash)
    emit
    kill -9 $$
    ;;
  silent-fail)
    echo 'network down' >&2
    exit 1
    ;;
  lost-session)
    case "$*" in *"--resume fake-session")
      echo '{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"fake-session"}'
      echo 'No conversation found with session ID: fake-session' >&2
      exit 1
      ;;
    esac
    emit | sed 's/fake-session/fake-session-2/'
    echo '{"type":"result","subtype":"success","result":"partial work","is_error":false}'
    exit 0
    ;;
  crash-child)
    sleep 30 &
    echo $! >> "$FAKE_CLAUDE_PIDS"
    emit
    kill -9 $$
    ;;
  stubborn) trap '' TERM ;;
esac

echo $$ >> "$FAKE_CLAUDE_PIDS"
sleep 30 &
echo $! >> "$FAKE_CLAUDE_PIDS"
sleep 30 >/dev/null 2>&1 &
echo $! >> "$FAKE_CLAUDE_PIDS"
emit
wait
