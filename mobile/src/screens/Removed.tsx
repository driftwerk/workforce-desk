import { Icon } from "../icons";
import { removeComputer, type Computer } from "../native";
import { push } from "../nav";
import { Button } from "../ui";
import { lostWords } from "../words";

const failed = (e: unknown): void => console.warn("a computer couldn’t be let go:", e);

/** A computer removed this phone: what that did. */
export function Removed({ computer }: { computer: Computer }) {
  const { id, name } = computer;
  const lost = lostWords(computer);
  return (
    <main className="screen plain">
      <div className="bottom" />
      <span className="badge">
        <Icon name="computer" size={36} />
      </span>
      <h1>This phone was disconnected</h1>
      <p className="muted lead">It was removed in Desk on {name}. Everything from that computer has been deleted from this phone.</p>
      {lost && (
        <section className="card">
          <p>{lost} What you wrote here is deleted too.</p>
        </section>
      )}
      <div className="bottom" />
      <Button kind="main" onPress={() => void removeComputer(id).then(() => push({ page: "pair" }), failed)}>
        Connect it again
      </Button>
      <Button onPress={() => void removeComputer(id).catch(failed)}>Done</Button>
    </main>
  );
}
