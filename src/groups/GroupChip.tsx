import { groupDot } from "./bosses";
import type { ItemKey } from "./model";
import { useLayout } from "./store";

/** The group's dot, in its colour. */
export function GroupDot({ id }: { id: string }) {
  return <span className="grp-dot" style={{ background: groupDot(id) }} aria-hidden="true" />;
}

/** "● Acme" beside a session's or an agent's name, for what sits in a group
 *  (nothing for Ungrouped). */
export function GroupChip({ item, className = "" }: { item: ItemKey; className?: string }) {
  const { groups } = useLayout();
  const group = groups.find((g) => g.items.includes(item));
  return group ? <Chip id={group.id} name={group.name} title={`In ${group.name}`} className={className} /> : null;
}

/** "● Acme" beside a boss's name in its conversation over the group: none
 *  once the group is gone. */
export function BossedGroupChip({ group, boss }: { group: string; boss: string }) {
  const name = useGroupName(group);
  return name === null ? null : <Chip id={group} name={name} title={`${boss} is ${name}’s boss`} />;
}

/** Group `id`'s name, as the sidebar has it; null once it is gone. */
export const useGroupName = (id: string): string | null => useLayout().groups.find((g) => g.id === id)?.name ?? null;

function Chip({ id, name, title, className = "" }: { id: string; name: string; title: string; className?: string }) {
  return (
    <span className={`chip chip-group ${className}`} title={title}>
      <GroupDot id={id} />
      {name}
    </span>
  );
}
