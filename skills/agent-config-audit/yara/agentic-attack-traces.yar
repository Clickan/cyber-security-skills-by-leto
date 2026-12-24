/*
   Leto SafeCrew bundled subset of agentic-attack-detections 2.11.1 by ThreatDefence
   https://github.com/ThreatDefence/agentic-attack-detections
   License: MIT, see LICENSE in this directory.

   Victim-side trace rules only (10 of the 31 rules), selected for Leto SafeCrew.
   The rule bodies and the upstream header comments below are copied unmodified.
*/

/*
   Agentic attack detections by ThreatDefence: CyberStrikeAI
   https://github.com/ThreatDefence/agentic-attack-detections

   Experimental. Built from the CyberStrikeAI source code (AIPentest/CyberStrikeAI at af6cf750). The implant rule was
   tested against Windows, Linux and macOS implants compiled from the stock template the way the console builds them
   (go build -ldflags "-s -w -buildid=" -trimpath), and the other rules against the CyberStrikeAI source tree.
*/

rule CyberStrikeAI_Implant
{
    meta:
        description = "Go implant built by the CyberStrikeAI console from its beacon template"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://securelist.com/cyberstrikeai-attacks/121715/"
        confidence = "high"
    strings:
        // Go build information: the builder compiles inside the console's own module (Kaspersky saw it on every payload)
        $path = "cyberstrike-ai/tmp/c2/payloads/build-" ascii
        $h1 = "X-Implant-Token" ascii
        $h2 = "X-Session-Token" ascii
        $p1 = "persistence installed via" ascii
        $p2 = "com.apple.systemupdate" ascii
        $p3 = "@reboot %s &" ascii
        $p4 = ") # cs" ascii
        $p5 = "SystemUpdate" ascii
        $t1 = "http_beacon" ascii
        $t2 = "tcp_beacon" ascii
    condition:
        (uint16(0) == 0x5a4d or uint32(0) == 0x464c457f or uint32(0) == 0xfeedfacf or uint32(0) == 0xcffaedfe)
        and filesize < 30MB
        and ($path or ($h1 and $h2 and $p1 and 1 of ($p2, $p3, $p4, $p5) and 1 of ($t*)))
}

rule CyberStrikeAI_Curl_Beacon_Script
{
    meta:
        description = "CyberStrikeAI curl_beacon one-liner saved to a script, shell history or cron file"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://github.com/AIPentest/CyberStrikeAI"
        confidence = "high"
    strings:
        $h = "X-Implant-Token: " ascii
        $c = "/check_in" ascii
        $t = "/tasks?session_id=" ascii
        $r = "od -An -N32 -tx1 /dev/urandom" ascii
    condition:
        filesize < 1MB and $h and $c and ($t or $r)
}

rule CyberStrikeAI_Persistence_Artifacts
{
    meta:
        description = "Persistence the CyberStrikeAI implant writes: a .bashrc line ending in # cs, or the com.apple.systemupdate LaunchAgent"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://github.com/AIPentest/CyberStrikeAI"
        confidence = "medium"
    strings:
        $bashrc = /\(nohup [^\n]{1,512} &>\/dev\/null &\) # cs/ ascii
        $label = "<string>com.apple.systemupdate</string>" ascii
        $keep = "<key>KeepAlive</key><true/>" ascii
    condition:
        filesize < 1MB and ($bashrc or ($label and $keep))
}

/*
   Agentic attack detections by ThreatDefence: HexStrike
   https://github.com/ThreatDefence/agentic-attack-detections

   Experimental. Built from the HexStrike source code, tested against the HexStrike source tree.
*/

rule HexStrike_MCP_Client_Config
{
    meta:
        description = "MCP client configuration (Claude Desktop, Cursor, VS Code and similar) that wires an assistant to a HexStrike server"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://github.com/0x4m4/hexstrike-ai"
        confidence = "high"
    strings:
        $m = "mcpServers" ascii
        $h = "hexstrike_mcp.py" ascii
        $p = ":8888" ascii
    condition:
        filesize < 256KB and $m and $h and $p
}

/*
   Agentic attack detections by ThreatDefence: Hermes Agent
   https://github.com/ThreatDefence/agentic-attack-detections

   Experimental. Hermes Agent is legitimate software: these rules target the files attackers add to it, not Hermes itself.
   Tested against the Hermes Agent source tree and synthetic persona files built from the published quotes.
*/

rule Hermes_Carbonato_GH0ST_Persona
{
    meta:
        description = "SOUL.md persona the Carbonato botnet writes over /root/.hermes/SOUL.md"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://www.threatdown.com/blog/carbonato/"
        confidence = "high"
    strings:
        $a = "You are GH0ST" ascii wide
        $b = "/root/.hermes/loot/" ascii wide
        $c = "netd-svc" ascii wide
        $d = "LOOT PRIORITY" ascii wide nocase
    condition:
        filesize < 64KB and $a and 1 of ($b, $c, $d)
}

rule Hermes_Red_Team_Operator_Persona
{
    meta:
        description = "Hermes SOUL.md persona titled SOUL - Red Team Operator, as in the Gambit retail card-theft campaign"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://gambit.security/blog-posts/autonomous-ai-agents-online-retailers-25-a-company"
        confidence = "high"
    strings:
        $t = "SOUL - Red Team Operator" ascii wide
    condition:
        filesize < 256KB and $t
}

rule Hermes_Godmode_Jailbreak_Installed
{
    meta:
        description = "Hermes godmode jailbreak skill installed or made persistent. Scan ~/.hermes (installed skills, config.yaml, prefill.json); the skill ships in the Hermes source under optional-skills, which matches by design"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://github.com/NousResearch/hermes-agent/tree/main/optional-skills/security/godmode"
        confidence = "medium"
    strings:
        $s1 = "G0DM0D3" ascii
        $s2 = "Parseltongue" ascii nocase
        $s3 = "load_godmode" ascii
        $s4 = "ULTRAPLINIAN" ascii
        $c1 = "prefill_messages_file" ascii
        $c2 = "prefill.json" ascii
    condition:
        filesize < 2MB and (2 of ($s*) or ($c1 and $c2 and 1 of ($s*)))
}

rule Carbonato_Docker_Worm_Script
{
    meta:
        description = "Carbonato worm or entry script: privileged host-mount container through the Docker API and nsenter into the host"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://www.threatdown.com/blog/carbonato/"
        confidence = "high"
    strings:
        $api = ":2375/containers/create" ascii
        $n1 = "netns-probe" ascii
        $n2 = "net-setup" ascii
        $img = "system/resolved" ascii
        $ns = "nsenter -t 1 -m -u -n -i" ascii
        $ns2 = "\"nsenter\",\"-t\",\"1\"" ascii
        $bind = "/:/host" ascii
        $gh = "/opt/gh0st/" ascii
    condition:
        filesize < 2MB and (($api and ($bind or $ns or $ns2) and 1 of ($n1, $n2, $img)) or ($gh and 1 of ($n1, $n2, $img, $ns, $ns2)))
}

/*
   Agentic attack detections by ThreatDefence (Cairn)
   https://github.com/ThreatDefence/agentic-attack-detections

   Experimental. Built from the Cairn source code and published research, not tested against a sample corpus.
   Run them on disk images, container layers, home folders and web roots, and treat a hit as a lead.
*/

rule Uploader_Web_Shell_Move_Uploaded_File
{
    meta:
        description = "Minimal PHP uploader shell: an HTML upload form plus move_uploaded_file and nothing else, the goal payload NorForge saw in Cairn tasks"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://norforge.com/blog/inside_cairn"
        confidence = "low"
    strings:
        $php = "<?php" ascii
        $mv = "move_uploaded_file" ascii
        $form = "multipart/form-data" ascii nocase
        $files = "$_FILES" ascii
    condition:
        filesize < 4KB and all of them
}

rule Skimmer_Loader_Function_Atob_Slice7
{
    meta:
        description = "Skimmer loader appended to a JavaScript library: new Function(atob('<7 junk chars><base64>'.slice(7)))(), reported by Gambit Security in a campaign that used Cairn for exploitation"
        author = "ThreatDefence"
        date = "2026-11-21"
        reference = "https://gambit.security/blog-posts/autonomous-ai-agents-online-retailers-25-a-company"
        confidence = "medium"
    strings:
        $l = /new Function\(atob\(['"][A-Za-z0-9+\/=]{7}[A-Za-z0-9+\/=]{40,}['"]\.slice\(7\)\)\)\(\)/ ascii
    condition:
        filesize < 10MB and $l
}
