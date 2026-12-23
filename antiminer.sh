#!/usr/bin/env bash
# Stops LXC containers running known miners. Run on each Proxmox NODE, not on the bot server.
export PATH=$PATH:/usr/sbin:/sbin
WEBHOOK_URL=""     # optional Discord webhook for alerts
EXEMPT_VMIDS=""    # example: "101 102"
NAMES='^(xmrig|xmr-stak.*|minerd|cpuminer.*|ccminer|ethminer|t-rex|lolminer|nbminer|phoenixminer|gminer|nanominer|srbminer.*|kdevtmpfsi|kinsing)$'
PROC=${PROC:-/proc}
declare -A seen
while read -r pid comm args; do
  [[ ${comm,,} =~ $NAMES || $args =~ stratum\+(tcp|ssl|tls):// ]] || continue
  vmid=$(sed -nE 's#.*/lxc/([0-9]+)(/.*)?$#\1#p' "$PROC/$pid/cgroup" 2>/dev/null | head -n1)
  [[ -z $vmid || " $EXEMPT_VMIDS " == *" $vmid "* || -n ${seen[$vmid]:-} ]] && continue
  seen[$vmid]=1
  msg="Anti-mining: stopping container $vmid (process: ${comm//[^a-zA-Z0-9._-]/})"
  logger -t antiminer "$msg"
  pct stop "$vmid"
  [[ -n $WEBHOOK_URL ]] && curl -s -m 10 -H 'Content-Type: application/json' -d "{\"content\":\"$msg\"}" "$WEBHOOK_URL" >/dev/null
done < <(ps -eo pid=,comm=,args=)
exit 0
