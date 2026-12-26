import { useEffect, useState } from "react";
import { LICENCES, type Licence as Words, type LicencesOf } from "../licences";
import { Bar, Problem } from "../ui";

/** The full licences of one part of the app. */
export function Licence({ of }: { of: LicencesOf }) {
  const { title, load } = LICENCES[of];
  const [licences, setLicences] = useState<Words[] | "loading" | "failed">("loading");
  useEffect(() => {
    let isShown = true;
    const say = (now: Words[] | "failed") => isShown && setLicences(now);
    load().then(say, () => say("failed"));
    return () => {
      isShown = false;
    };
  }, [load]);
  return (
    <main className="screen notices">
      <Bar title={title} />
      {licences === "loading" && (
        <p className="muted" role="status">
          Opening the licences…
        </p>
      )}
      {licences === "failed" && <Problem>Desk couldn’t open these licences. Go back and try again.</Problem>}
      {Array.isArray(licences) && licences.map((licence, i) => <Entry key={i} {...licence} />)}
    </main>
  );
}

function Entry({ of, licence, note, text }: Words) {
  const [first = "", ...others] = of;
  const name = first.replace(/ \(https:.*\)$/, "");
  return (
    <section className="licence">
      <h2>{others.length > 0 ? `${name} and ${others.length} more` : name}</h2>
      {licence && <p className="muted">{licence}</p>}
      {(others.length > 0 || name !== first) && <p>{of.join(", ")}</p>}
      {note && <p>{note}</p>}
      <pre>{text}</pre>
    </section>
  );
}
