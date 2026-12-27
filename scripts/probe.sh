#!/usr/bin/env bash
# Quick look at a running API: health, match list and one full scorecard.
B=${1:-http://localhost:4100/api}
for p in health ready config; do curl -s "$B/$p"; echo; done
curl -s "$B/matches" | node -e 'const {matches}=JSON.parse(require("fs").readFileSync(0));for(const m of matches)console.log(m.id,m.status,m.title,"seq",m.lastSeq,m.state?`${m.state.runs}/${m.state.wickets} (${m.state.overs})`:"-",m.result??"")'
ID=$(curl -s "$B/matches" | node -pe 'JSON.parse(require("fs").readFileSync(0)).matches.find(m=>m.status=="COMPLETED").id')
curl -s "$B/matches/$ID/scorecard" | node -e 'const c=JSON.parse(require("fs").readFileSync(0)).scorecard;for(const i of c.innings){console.log("\n"+i.teamName,`${i.runs}/${i.wickets} (${i.overs})`,JSON.stringify(i.extras));for(const b of i.batting)console.log("  ",b.name.padEnd(22),b.dismissal.padEnd(44),b.runs,b.balls,b.strikeRate);for(const b of i.bowling)console.log("     ",b.name.padEnd(20),b.overs,b.maidens,b.runs,b.wickets,b.economy)}'
curl -s "$B/matches/$ID" | node -pe 'JSON.parse(require("fs").readFileSync(0)).match.summaries.map(s=>s.text).join("\n")'
curl -s "$B/matches/$ID/commentary" | node -pe 'JSON.parse(require("fs").readFileSync(0)).commentary.slice(-14).map(c=>c.seq+" "+c.text).join("\n")'
