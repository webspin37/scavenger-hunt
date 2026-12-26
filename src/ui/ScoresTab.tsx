import { useMemo } from "react";
import {
  scoreTeam,
  type Item,
  type SubmissionWithRefs,
  type TeamRef,
} from "../types";

type ScoresProps = {
  items: Item[];
  subs: SubmissionWithRefs[];
  teams?: TeamRef[];
};

export function ScoresTab({
  items,
  subs,
  teams,
  playerTeamId,
}: ScoresProps & { playerTeamId?: string }) {
  if (playerTeamId === undefined) return <JudgeScores items={items} subs={subs} teams={teams} />;

  const score = scoreTeam(items, subs, playerTeamId);
  return (
    <section className="team-score player-score">
      <h2>SCORE: {score.total}</h2>
      <table className="score-table" aria-label="Your team points">
        <tbody>
          <tr><th scope="row">Photos</th><td>{score.photo}</td></tr>
          <tr><th scope="row">Videos</th><td>{score.video}</td></tr>
          <tr><th scope="row">Checkoffs</th><td>{score.checkoff}</td></tr>
        </tbody>
      </table>
    </section>
  );
}

function JudgeScores({ items, subs, teams }: ScoresProps) {
  const rows = useMemo(() => {
    const names = new Map<string, string>();
    for (const { fk_team_id: id, teams: team } of subs) {
      names.set(id, team?.team_name ?? names.get(id) ?? "Team");
    }
    for (const team of teams ?? []) names.set(team.team_id, team.team_name);
    return [...names]
      .map(([id, name]) => ({ id, name, score: scoreTeam(items, subs, id) }))
      .sort((a, b) => b.score.total - a.score.total || a.name.localeCompare(b.name));
  }, [items, subs, teams]);

  if (!rows.length) return <p className="msg">No scores yet.</p>;
  return (
    <div className="judge-scores">
      <table className="score-table" aria-label="Team scores">
        <thead>
          <tr>
            <th scope="col">Team</th>
            <th scope="col">IRL</th>
            <th scope="col">Photos</th>
            <th scope="col">Videos</th>
            <th scope="col" aria-sort="descending">Totals</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ id, name, score }) => (
            <tr key={id}>
              <th scope="row">{name}</th>
              <td>{score.checkoff}</td>
              <td>{score.photo}</td>
              <td>{score.video}</td>
              <td>{score.total}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
