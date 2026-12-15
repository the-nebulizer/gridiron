import fs from 'node:fs';
const dir = process.argv[2]; const prev = process.argv[3];
const pos = ['QB','RB','WR','TE','K','DEF'].map(p=>`position[]=${p}`).join('&');
const L = await (await fetch(`https://api.sleeper.app/v1/league/${prev}`)).json();
fs.writeFileSync(`${dir}/league.json`, JSON.stringify(L));
console.log('2025 league', L.name, 'teams', L.total_rosters, 'playoff start', L.settings.playoff_week_start, 'median', L.settings.league_average_match);
for (let w = 1; w <= 17; w++) {
  for (const kind of ['stats','projections']) {
    const a = await (await fetch(`https://api.sleeper.app/${kind}/nfl/2025/${w}?season_type=regular&${pos}`)).json();
    fs.writeFileSync(`${dir}/${kind}${w}.json`, JSON.stringify(a.map(x=>({id:x.player_id,team:x.team,opp:x.opponent,pos:x.player?.position,name:x.player ? `${x.player.first_name} ${x.player.last_name}`:x.player_id,stats:x.stats}))));
  }
  fs.writeFileSync(`${dir}/m${w}.json`, JSON.stringify(await (await fetch(`https://api.sleeper.app/v1/league/${prev}/matchups/${w}`)).json()));
  process.stdout.write(w + ' ');
}
