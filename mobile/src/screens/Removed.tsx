import { Icon } from "../icons";
import { removeComputer, type Computer } from "../native";
import { push } from "../nav";
import { Button } from "../ui";
import { messages } from "../words";

const failed = (e: unknown): void => console.warn("a computer couldn’t be let go:", e);

/** A computer removed this phone: what that did. */
export function Removed({ computer }: { computer: Computer }) {
  const { id, name, unsent } = computer;
  return (
    <main className="screen plain">
      <div className="bottom" />
      <span className="badge">
        <Icon name="computer" size={36} />
      </span>
      <h1>This phone was disconnected</h1>
      <p className="muted lead">It was removed in Desk on {name}. Everything from that computer has been deleted from this phone.</p>
      {unsent > 0 && (
        <section className="card">
          <p>
            {messages(unsent)} you wrote {unsent === 1 ? "was" : "were"} never sent, and {unsent === 1 ? "is" : "are"} deleted too.
          </p>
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
