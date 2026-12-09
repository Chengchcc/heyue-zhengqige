#!/usr/bin/env bash
# review-doc.sh —— 终端看 diff、引用原文、留言、发到 tmux 聊天 pane
#
# 用法：
#   scripts/review-doc.sh open drafts/vol1/ch01.md [对照提交，默认 HEAD]
#   scripts/review-doc.sh comment     # 只记入队列，不立即发送
#   scripts/review-doc.sh flush       # 把队列里未发的评论一次发到聊天 pane
#   scripts/review-doc.sh send        # 记一条并立即发送（单条）
#
# 流程：
#   1) 左 pane 运行 open，整份文档带未改动上下文 + 词级 diff 高亮；
#   2) 鼠标滚轮/翻页，C-b [ 进 copy-mode 选中原文，Enter 复制；
#   3) 运行 comment 留下评论（进队列）；全部看完后运行 flush 一次发完。
#
# 依赖：git、tmux、less。没有 tmux 时只记笔记。

set -euo pipefail

SELF=$(readlink -f "${BASH_SOURCE[0]}")
SCRIPT_DIR=$(cd "$(dirname "$SELF")" && pwd)
REPO_ROOT=$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel 2>/dev/null || dirname "$SCRIPT_DIR")
cd "$REPO_ROOT"

STATE=${TMPDIR:-/tmp}/review-doc.$(basename "$REPO_ROOT").current
NOTES_DIR=$REPO_ROOT/reports
VIEWER=${VIEWER:-"less -R"}

usage() {
  sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

read_selection() {
  tmux save-buffer - 2>/dev/null || true
}

clean_selection() {
  sed -E 's/^[ +-]//' | tr '\n' ' ' | sed -E 's/[[:space:]]+/ /g; s/^ //; s/ $//'
}

detect_chat() {
  tmux list-panes -a -F '#{pane_id} #{pane_current_command} #{pane_title}' 2>/dev/null \
    | awk 'tolower($2) ~ /(omp|node|bun)/ {print $1; exit}'
}

notes_path() {
  local file=""
  [ -f "$STATE" ] && file=$(cat "$STATE")
  local doc; doc=$(basename "${file:-ch01.md}")
  printf '%s/%s-review-notes.md\n' "$NOTES_DIR" "${doc%.md}"
}

ask_comment() {
  local comment
  printf '改法/评论（直接回车取消）: ' >&2
  IFS= read -r comment || true
  printf '%s' "$comment"
}

append_note() {
  local mark=$1 sel=$2 comment=$3 notes
  notes=$(notes_path)
  mkdir -p "$NOTES_DIR"
  printf -- '- [%s] %s 「%s」 → %s\n' "$mark" "$(date +%H:%M)" "$sel" "$comment" >> "$notes"
  printf '%s\n' "$notes"
}

cmd_open() {
  local file=${1:-}
  [ -n "$file" ] || usage
  if [ ! -f "$file" ]; then
    echo "文件不存在：$file" >&2
    echo "用例：scripts/review-doc.sh open drafts/vol1/ch01.md [基准提交]" >&2
    exit 1
  fi
  local base=${2:-HEAD}
  if ! git rev-parse --verify --quiet "$base" >/dev/null; then
    echo "基准提交不存在：$base（用 git log --oneline 查完整 sha）" >&2
    exit 1
  fi
  base=$(git rev-parse --short "$base")
  local diff
  diff=$(git diff --color=always --word-diff=color -U99999 "$base" -- "$file" || true)
  if [ -z "$diff" ]; then
    echo "没有差异：$file 相对 $base 无改动（或该文件在此提交中不存在）" >&2
    exit 0
  fi
  printf '%s\n' "$file" > "$STATE"
  echo "审稿：$file（对照 $base）"
  local me; me=$(basename "$0")
  echo "滚轮/翻页；选中原文后运行：$me comment（或 send 立即发）"
  echo
  printf '%s\n' "$diff" | $VIEWER
}

cmd_comment() {
  local sel; sel=$(read_selection | clean_selection)
  if [ -z "$sel" ]; then
    echo "tmux 剪贴板是空的：先选中原文" >&2; exit 1
  fi
  local comment; comment=$(ask_comment)
  [ -n "$comment" ] || exit 0
  local notes; notes=$(append_note ' ' "$sel" "$comment")
  echo "已记入 $notes（待 flush）"
}

cmd_send() {
  local chat=""
  while [ $# -gt 0 ]; do case "$1" in --chat) chat=${2:-}; shift 2;; *) shift;; esac; done
  local sel; sel=$(read_selection | clean_selection)
  if [ -z "$sel" ]; then echo "tmux 剪贴板是空的：先选中原文" >&2; exit 1; fi
  local comment; comment=$(ask_comment)
  [ -n "$comment" ] || exit 0
  local notes; notes=$(append_note 'x' "$sel" "$comment")
  [ -n "$chat" ] || chat=$(detect_chat)
  if [ -n "${chat:-}" ]; then
    tmux send-keys -t "$chat" -l -- "「$sel」 → $comment"
    tmux send-keys -t "$chat" Enter
    echo "已发到 $chat，并记入 $notes"
  else
    echo "没找到聊天 pane；已记入 $notes（用 flush 重发）"
  fi
}

cmd_flush() {
  local chat=""
  while [ $# -gt 0 ]; do case "$1" in --chat) chat=${2:-}; shift 2;; *) shift;; esac; done
  local notes; notes=$(notes_path)
  if [ ! -f "$notes" ]; then echo "没有 $notes"; exit 0; fi
  local pending; pending=$(grep -c '^- \[ \] ' "$notes" 2>/dev/null || true)
  if [ "${pending:-0}" -eq 0 ]; then echo "没有待发评论"; exit 0; fi
  [ -n "$chat" ] || chat=$(detect_chat)
  if [ -z "${chat:-}" ]; then
    echo "没找到聊天 pane；待发评论："
    grep '^- \[ \] ' "$notes"
    exit 1
  fi
  local n=0 line msg
  while IFS= read -r line; do
    msg=${line#- \[ \] }
    msg=$(printf '%s' "$msg" | sed -E 's/^[0-9]{1,2}:[0-9]{2} //')
    tmux send-keys -t "$chat" -l -- "$msg"
    tmux send-keys -t "$chat" Enter
    sleep 0.25
    n=$((n + 1))
  done < <(grep '^- \[ \] ' "$notes")
  sed -i '/^- \[ \] /s/^- \[ \] /- [x] /' "$notes"
  echo "已发 $n 条到 $chat"
}

case "${1:-}" in
  open) shift; cmd_open "$@" ;;
  comment) shift; cmd_comment "$@" ;;
  send) shift; cmd_send "$@" ;;
  flush) shift; cmd_flush "$@" ;;
  *) usage ;;
esac
