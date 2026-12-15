import fs from 'node:fs';
const dir = process.argv[2];
const pos = ['QB','RB','WR','TE','K','DEF'].map(p=>`position[]=${p}`).join('&');
for (let w = 1; w <= 15; w++) {
  for (const kind of ['stats','projections']) {
    if (kind==='stats' && w===15) continue;
    const r = await fetch(`https://api.sleeper.app/${kind}/nfl/2026/${w}?season_type=regular&${pos}`);
    const a = await r.json();
    fs.writeFileSync(`${dir}/${kind}${w}.json`, JSON.stringify(a.map(x=>({id:x.player_id,team:x.team,opp:x.opponent,date:x.date,pos:x.player?.position,name:x.player ? `${x.player.first_name} ${x.player.last_name}`:x.player_id,stats:x.stats}))));
    console.log(kind, w, a.length);
  }
}
