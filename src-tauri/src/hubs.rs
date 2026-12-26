//! The hubs Desk talks to. The list lives in `hubs.json`; each hub's
//! paired-device token lives with the app's secrets. The local hub is always
//! first, once `desk-hubd` has paired Desk with it.
//!
//! The page is told each hub but never its token: it reaches a hub by id,
//! through `hub_io`, which adds the token on this side.

use desk_core::backend::{Backend, Connection};
use desk_core::host::Host;
use desk_core::{LOCAL_HUB_ID, Paths, Secrets, device_token_account, device_token_address_account};
use eyre::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HubRecord {
    pub id: String,
    pub label: String,
    pub url: String,
}

/// A hub as Desk reaches it. Serialized for the page without its token;
/// deliberately not `Debug`, which would print it.
#[derive(Clone, Serialize)]
pub struct HubAccount {
    pub id: String,
    pub label: String,
    pub url: String,
    pub local: bool,
    /// The machine whose hub it is (one of the person's own computers,
    /// reached over SSH); none for this computer's and every workspace.
    pub machine: Option<String>,
    /// Changes whenever the token does, so the page can tell a hub paired
    /// again (or a renewed token) from the one it had; see [`revision`].
    pub revision: String,
    /// The address Desk signed in at, when it isn't `url`: then `token` is
    /// empty.
    #[serde(rename = "movedFrom", skip_serializing_if = "Option::is_none")]
    pub moved_from: Option<String>,
    #[serde(skip)]
    pub token: String,
}

impl HubAccount {
    fn new(id: String, label: String, url: String, local: bool, token: String) -> Self {
        Self {
            revision: revision(&token),
            id,
            label,
            url,
            local,
            machine: None,
            moved_from: None,
            token,
        }
    }

    /// As its record says, signed in at `address`.
    fn moved(record: HubRecord, address: String) -> Self {
        Self {
            moved_from: Some(address),
            ..Self::new(record.id, record.label, record.url, false, String::new())
        }
    }
}

/// How a machine's hub is named among the hubs: `machine:<id>`. No hub's
/// id from its address can have a `:`, so no workspace can take one.
pub const MACHINE_HUB: &str = "machine:";

/// The machine a hub id names, if it names one.
pub fn machine_of(hub: &str) -> Option<&str> {
    hub.strip_prefix(MACHINE_HUB)
}

/// Machine `link`'s hub as the page reaches it, with its device token,
/// from `connection` (the tokens as read over SSH, the forward's address).
pub fn machine_account(link: &desk_machine::Link, connection: Connection) -> Option<HubAccount> {
    let m = link.machine();
    let mut account = HubAccount::new(
        format!("{MACHINE_HUB}{}", m.id),
        m.name.clone(),
        connection.gateway_url,
        false,
        connection.device_token?,
    );
    account.machine = Some(m.id.to_string());
    Some(account)
}

/// Every machine whose hub Desk has reached and can reach now, without
/// asking over SSH (the page reads this at each load).
pub fn machine_accounts(machines: &desk_machine::Machines) -> Vec<HubAccount> {
    machines
        .list()
        .iter()
        .filter_map(|m| machines.get(m.id.as_str()))
        .filter_map(|link| machine_account(&link, link.ready()?))
        .collect()
}

/// An opaque stand-in for `token`: a hash of it under a key this run of
/// Desk picked at random. It tells tokens apart, says nothing about them,
/// and can't be matched with one from another run or another computer.
pub fn revision(token: &str) -> String {
    use sha2::{Digest, Sha256};
    static KEY: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();
    let key = KEY.get_or_init(|| {
        use rand::RngExt;
        let mut key = [0u8; 32];
        rand::rng().fill(&mut key);
        key
    });
    let digest = Sha256::new()
        .chain_update(key)
        .chain_update(token.as_bytes())
        .finalize();
    digest[..8].iter().map(|b| format!("{b:02x}")).collect()
}

/// The hubs of other workspaces; the local hub is never one of them.
pub fn read_records(paths: &Paths) -> Result<Vec<HubRecord>> {
    let mut records: Vec<HubRecord> = match std::fs::read_to_string(paths.hubs()) {
        Ok(s) => serde_json::from_str(&s)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
        Err(e) => return Err(e.into()),
    };
    records.retain(|r| r.id != LOCAL_HUB_ID);
    Ok(records)
}

/// Whether hub `id` is still paired, from a read of the records: only a
/// read that worked, and doesn't name it, says it isn't.
pub fn still_paired(records: Result<Vec<HubRecord>>, id: &str) -> bool {
    records.map_or(true, |r| r.iter().any(|x| x.id == id))
}

fn write_records(paths: &Paths, records: &[HubRecord]) -> Result<()> {
    desk_core::write_private(&paths.hubs(), &serde_json::to_string_pretty(records)?)
}

/// A stable id from the hub's address: `workforce.example.com` → `workforce-example-com`.
pub fn id_for(url: &str) -> Result<String> {
    let host = url
        .split("://")
        .nth(1)
        .and_then(|rest| rest.split(['/', ':']).next())
        .filter(|h| !h.is_empty())
        .ok_or_else(|| eyre::eyre!("{url} is not a hub address"))?;
    Ok(host
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect())
}

/// The app's own secrets (remote hubs' device tokens), kept on this
/// computer wherever the backend runs.
pub fn app_secrets(paths: &Paths) -> Result<Secrets> {
    Secrets::for_host(paths, &Host::Native)
}

/// Every hub Desk can reach, with its device token: what each page load
/// asks. Secrets are read from the store once per process (`desk_core::vault`),
/// so a reload reads none.
pub fn accounts(paths: &Paths, backend: Option<&Backend>) -> Result<Vec<HubAccount>> {
    let local = match backend {
        Some(b) => b.connection()?,
        None => None,
    };
    accounts_with(paths, local, &app_secrets(paths)?)
}

fn accounts_with(
    paths: &Paths,
    local: Option<Connection>,
    secrets: &Secrets,
) -> Result<Vec<HubAccount>> {
    let mut out: Vec<HubAccount> = local.and_then(local_account).into_iter().collect();
    for r in read_records(paths)? {
        if let Some(token) = secrets.get_account(&device_token_account(&r.id))? {
            let address = signed_in_at(paths, secrets, &r)?;
            out.push(match same_place(&address, &r.url) {
                true => HubAccount::new(r.id, r.label, r.url, false, token),
                false => HubAccount::moved(r, address),
            });
        }
    }
    Ok(out)
}

/// The addresses the store wouldn't keep, for as long as Desk runs, by the
/// list of hubs and the hub's id: it is asked once a start.
type Unkept = BTreeMap<(PathBuf, String), String>;

fn unkept() -> MutexGuard<'static, Unkept> {
    static UNKEPT: Mutex<Unkept> = Mutex::new(BTreeMap::new());
    UNKEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// The address kept with hub `id`'s token.
fn kept_address(paths: &Paths, secrets: &Secrets, id: &str) -> Result<Option<String>> {
    if let Some(address) = unkept().get(&(paths.hubs(), id.to_string())) {
        return Ok(Some(address.clone()));
    }
    secrets.get_account(&device_token_address_account(id))
}

/// The address `record`'s token is for: the record's, kept, on an install
/// from before it was.
fn signed_in_at(paths: &Paths, secrets: &Secrets, record: &HubRecord) -> Result<String> {
    if let Some(address) = kept_address(paths, secrets, &record.id)? {
        return Ok(address);
    }
    if let Err(e) = secrets.set_account(&device_token_address_account(&record.id), &record.url) {
        tracing::warn!(hub = %record.id, error = %e, "a workspace's address wasn't kept yet");
        unkept().insert((paths.hubs(), record.id.clone()), record.url.clone());
    }
    Ok(record.url.clone())
}

/// Whether Desk is signed in at `url`.
pub fn is_signed_in_at(paths: &Paths, secrets: &Secrets, url: &str) -> Result<bool> {
    let hubs = accounts_with(paths, None, secrets)?;
    Ok(hubs
        .iter()
        .any(|h| h.moved_from.is_none() && same_place(&h.url, url)))
}

/// The local hub's account, from its connection, once Desk is paired with it.
pub fn local_account(c: Connection) -> Option<HubAccount> {
    let token = c.device_token?;
    Some(HubAccount::new(
        LOCAL_HUB_ID.into(),
        desk_core::computer_name().unwrap_or_else(|| "This computer".into()),
        c.gateway_url,
        true,
        token,
    ))
}

/// Keeps a remote hub Desk has just been paired with. Pairing the same
/// address again (to connect as yourself, say) replaces its token where it
/// is: the id comes from the host, so it — and every grid, group and DM
/// that names its agents — stays the same, and so does its place.
/// The longest name a workspace is kept by (as the page's `NAME_MAX`).
pub const LABEL_MAX: usize = 60;

pub fn save(paths: &Paths, label: &str, url: &str, token: &str) -> Result<HubRecord> {
    save_with(&app_secrets(paths)?, paths, label, url, token)
}

pub(crate) fn save_with(
    secrets: &Secrets,
    paths: &Paths,
    label: &str,
    url: &str,
    token: &str,
) -> Result<HubRecord> {
    // https, or a hub on this computer by address: where its token may go.
    let url = desk_core::net::hub_url(url)
        .map_err(|e| eyre::eyre!(e))?
        .as_str()
        .trim_end_matches('/')
        .to_string();
    let record = HubRecord {
        id: id_for(&url)?,
        // At most a name's length, whatever the workspace called itself.
        label: label
            .trim()
            .chars()
            .take(LABEL_MAX)
            .collect::<String>()
            .trim_end()
            .to_string(),
        url,
    };
    if record.id == LOCAL_HUB_ID {
        eyre::bail!("that name is reserved for the local hub");
    }
    let mut records = read_records(paths)?;
    // Ids come from the host, and two hosts can make the same one
    // (`a.b-c.example`, `a-b.c.example`): a workspace elsewhere never takes
    // over another's id, and with it the conversations Desk keeps for it.
    if let Some(kept) = records
        .iter()
        .find(|r| r.id == record.id && !same_place(&r.url, &record.url))
    {
        eyre::bail!(
            "Desk is already connected to {} under that name. Remove it from Settings first.",
            kept.url
        );
    }
    let token_account = device_token_account(&record.id);
    if kept_address(paths, secrets, &record.id)?.is_some_and(|at| !same_place(&at, &record.url)) {
        secrets.delete_account(&token_account)?;
    }
    secrets.set_account(&device_token_address_account(&record.id), &record.url)?;
    unkept().remove(&(paths.hubs(), record.id.clone()));
    secrets.set_account(&token_account, token)?;
    match records.iter_mut().find(|r| r.id == record.id) {
        Some(listed) => *listed = record.clone(),
        None => records.push(record.clone()),
    }
    write_records(paths, &records)?;
    Ok(record)
}

/// What the workspaces know this Desk by, by address: the same however
/// often it signs in to one, and a new one once it is disconnected.
#[derive(Default, Serialize, Deserialize)]
struct Ids {
    #[serde(default)]
    known: BTreeMap<String, String>,
    /// Those asked for as another person, until that is approved.
    #[serde(default)]
    asked: BTreeMap<String, AskedAs>,
}

#[derive(Serialize, Deserialize)]
struct AskedAs {
    code: String,
    id: String,
}

/// Held while that file changes.
static IDS: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The ids kept, afresh when they can't be read: a new one only makes this
/// Desk another device there.
fn read_ids(paths: &Paths) -> Ids {
    let read = match std::fs::read_to_string(ids_file(paths)) {
        Ok(kept) => serde_json::from_str(&kept).map_err(eyre::Report::from),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Ids::default()),
        Err(e) => Err(e.into()),
    };
    read.unwrap_or_else(|e| {
        tracing::warn!(error = %e, "what the workspaces know Desk by couldn't be read");
        Ids::default()
    })
}

fn change_ids<T>(paths: &Paths, change: impl FnOnce(&mut Ids) -> T) -> Result<T> {
    let _turn = IDS.lock().unwrap_or_else(|e| e.into_inner());
    let mut ids = read_ids(paths);
    let changed = change(&mut ids);
    desk_core::write_private(&ids_file(paths), &serde_json::to_string_pretty(&ids)?)?;
    Ok(changed)
}

fn ids_file(paths: &Paths) -> PathBuf {
    paths.root.join("workspace-ids.json")
}

pub fn new_id() -> String {
    use rand::RngExt;
    let random: [u8; 16] = rand::rng().random();
    random.iter().map(|b| format!("{b:02x}")).collect()
}

/// What the workspace at `url` knows this Desk by ([`Ids`]), made and kept
/// the first time.
pub fn lasting_id(paths: &Paths, url: &str) -> Result<String> {
    change_ids(paths, |ids| {
        let known = ids.known.iter().find(|(at, _)| same_place(at, url));
        if let Some((_, id)) = known {
            return id.clone();
        }
        let id = new_id();
        ids.known.insert(url.to_string(), id.clone());
        id
    })
}

/// The pairing `code` at `url` was asked for as another person, with the id
/// `id`: a workspace leaves a device with the person it is already of.
pub fn asked_as_another(paths: &Paths, url: &str, code: &str, id: &str) -> Result<()> {
    change_ids(paths, |ids| {
        ids.asked.retain(|at, _| !same_place(at, url));
        let (code, id) = (code.to_string(), id.to_string());
        ids.asked.insert(url.to_string(), AskedAs { code, id });
    })
}

/// Whether the pairing `code` at `url` was asked for as another person.
pub fn is_another(paths: &Paths, url: &str, code: &str) -> bool {
    let ids = read_ids(paths);
    let mut asked = ids.asked.iter();
    asked.any(|(at, asked)| same_place(at, url) && asked.code == code)
}

/// The workspace at `url` knows this Desk by the id that its pairing as
/// another person was asked for with, from now on.
pub fn became_another(paths: &Paths, url: &str) -> Result<()> {
    change_ids(paths, |ids| {
        let of = ids.asked.keys().find(|at| same_place(at, url)).cloned();
        if let Some(asked) = of.and_then(|at| ids.asked.remove(&at)) {
            ids.known.retain(|at, _| !same_place(at, url));
            ids.known.insert(url.to_string(), asked.id);
        }
    })
}

fn forget_id(paths: &Paths, url: &str) -> Result<()> {
    change_ids(paths, |ids| {
        ids.known.retain(|at, _| !same_place(at, url));
        ids.asked.retain(|at, _| !same_place(at, url));
    })
}

/// Whether two hub addresses are the same place, as Desk keeps them.
pub(crate) fn same_place(a: &str, b: &str) -> bool {
    match (desk_core::net::hub_url(a), desk_core::net::hub_url(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a.trim_end_matches('/') == b.trim_end_matches('/'),
    }
}

/// Names paired hub `id` `label` (the name its workspace gives itself,
/// say): only the name changes, never its id, address or token.
pub fn rename(paths: &Paths, id: &str, label: &str) -> Result<HubRecord> {
    let label = label.trim();
    if label.is_empty() || label.chars().count() > LABEL_MAX {
        eyre::bail!("A workspace's name is 1 to 60 characters.");
    }
    let mut records = read_records(paths)?;
    let record = records
        .iter_mut()
        .find(|r| r.id == id)
        .ok_or_else(|| eyre::eyre!("Desk isn't connected to that workspace any more."))?;
    record.label = label.to_string();
    let renamed = record.clone();
    write_records(paths, &records)?;
    Ok(renamed)
}

pub fn remove(paths: &Paths, id: &str) -> Result<()> {
    let (gone, records): (Vec<_>, Vec<_>) =
        read_records(paths)?.into_iter().partition(|r| r.id == id);
    for record in &gone {
        if let Err(e) = forget_id(paths, &record.url) {
            tracing::warn!(error = %e, "what a workspace knew Desk by is still kept");
        }
    }
    write_records(paths, &records)?;
    let secrets = app_secrets(paths)?;
    secrets.delete_account(&device_token_account(id))?;
    unkept().remove(&(paths.hubs(), id.to_string()));
    secrets.delete_account(&device_token_address_account(id))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A store that counts what it is asked.
    #[derive(Default)]
    struct Counted {
        items: std::sync::Mutex<std::collections::HashMap<String, String>>,
        calls: std::sync::atomic::AtomicUsize,
        refuses: std::sync::atomic::AtomicBool,
    }

    impl desk_core::vault::Items for Counted {
        fn get(&self, account: &str) -> Result<Option<String>> {
            self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(self.items.lock().unwrap().get(account).cloned())
        }
        fn set(&self, account: &str, value: &str) -> Result<()> {
            self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            if self.refuses.load(std::sync::atomic::Ordering::SeqCst) {
                eyre::bail!("refused");
            }
            self.items
                .lock()
                .unwrap()
                .insert(account.into(), value.into());
            Ok(())
        }
        fn delete(&self, account: &str) -> Result<()> {
            self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.items.lock().unwrap().remove(account);
            Ok(())
        }
    }

    #[test]
    fn reloading_the_page_reads_nothing_from_the_keychain() {
        use desk_core::vault::{KeyOwner, Vault};
        use std::sync::atomic::Ordering;
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        desk_core::write_ports(
            &paths.hub_state(),
            &desk_core::HubPorts {
                postgres: 1,
                admin: 2,
                gateway: 3,
                memory: 4,
            },
        )
        .unwrap();
        // As an older Desk left them: one item per secret, the helper's and
        // a remote hub's.
        let store = std::sync::Arc::new(Counted::default());
        for (k, v) in [
            ("hub-gateway-token", "gateway"),
            ("hub-local-device-token", "local"),
            ("hub-a-example-com-device-token", "remote"),
        ] {
            store.items.lock().unwrap().insert(k.into(), v.into());
        }
        write_records(
            &paths,
            &[HubRecord {
                id: "a-example-com".into(),
                label: "Acme".into(),
                url: "https://a.example.com".into(),
            }],
        )
        .unwrap();
        let secrets = Secrets::Keyring(desk_core::Keyring::with(std::sync::Arc::new(
            Vault::new_as(dir.path(), store.clone(), KeyOwner::App),
        )));
        // What a page load asks: the local hub's connection, then every hub.
        let load = || {
            let c = desk_core::backend::read_connection(&paths, &secrets)
                .unwrap()
                .unwrap();
            assert_eq!(c.admin_token, "gateway");
            let all = accounts_with(&paths, Some(c), &secrets).unwrap();
            assert_eq!(
                all.iter().map(|a| a.token.as_str()).collect::<Vec<_>>(),
                ["local", "remote"]
            );
        };
        load();
        let first = store.calls.load(Ordering::SeqCst);
        assert!(first > 0);
        for _ in 0..5 {
            load();
        }
        assert_eq!(
            store.calls.load(Ordering::SeqCst),
            first,
            "a reload reads nothing"
        );
    }

    /// What `hubs_list` hands the page, serialized as the IPC sends it: each
    /// hub, and no token of any kind: not the local hub's gateway (admin)
    /// token, nor any hub's device token.
    #[test]
    fn the_page_is_never_given_a_token() {
        const SENTINEL: &str = "SENTINEL-ADMIN-7c41";
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        desk_core::write_ports(
            &paths.hub_state(),
            &desk_core::HubPorts {
                postgres: 1,
                admin: 2,
                gateway: 3,
                memory: 4,
            },
        )
        .unwrap();
        let secrets = Secrets::of(&paths, desk_core::KeyStore::File);
        secrets
            .set_account(desk_core::Secret::GatewayToken.account(), SENTINEL)
            .unwrap();
        save_with(
            &secrets,
            &paths,
            "Acme",
            "https://a.example.com",
            "remote-device",
        )
        .unwrap();
        let ipc = |local: Option<Connection>| {
            serde_json::to_string(&accounts_with(&paths, local, &secrets).unwrap()).unwrap()
        };
        // Not yet paired with the local hub: it isn't listed, rather than
        // listed with the admin token.
        let unpaired = desk_core::backend::read_connection(&paths, &secrets)
            .unwrap()
            .unwrap();
        assert_eq!(unpaired.admin_token, SENTINEL);
        let json = ipc(Some(unpaired));
        assert!(!json.contains(SENTINEL), "{json}");
        assert!(!json.contains("\"local\":true"));
        // Paired: the local hub is listed with its device token.
        secrets
            .set_account(&device_token_account(LOCAL_HUB_ID), "local-device")
            .unwrap();
        let paired = desk_core::backend::read_connection(&paths, &secrets)
            .unwrap()
            .unwrap();
        let json = ipc(Some(paired));
        for secret in [SENTINEL, "local-device", "remote-device"] {
            assert!(!json.contains(secret), "{json}");
        }
        let listed: Vec<serde_json::Value> = serde_json::from_str(&json).unwrap();
        assert_eq!(listed[0]["id"], "local");
        assert_eq!(listed[1]["id"], "a-example-com");
        assert!(listed.iter().all(|h| h.get("token").is_none()));
        // The revision tells the tokens apart, and changes with a new one.
        let (local, remote) = (listed[0]["revision"].clone(), listed[1]["revision"].clone());
        assert_ne!(local, remote);
        assert_eq!(local.as_str().unwrap().len(), 16);
        save_with(
            &secrets,
            &paths,
            "Acme",
            "https://a.example.com",
            "remote-again",
        )
        .unwrap();
        let again: Vec<serde_json::Value> =
            serde_json::from_str(&ipc(Some(read_connection_now(&paths, &secrets)))).unwrap();
        assert_eq!(again[0]["revision"], local);
        assert_ne!(again[1]["revision"], remote);
    }

    fn read_connection_now(paths: &Paths, secrets: &Secrets) -> Connection {
        desk_core::backend::read_connection(paths, secrets)
            .unwrap()
            .unwrap()
    }

    #[test]
    fn a_hub_is_kept_only_where_its_token_may_go() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let secrets = Secrets::of(&paths, desk_core::KeyStore::File);
        for refused in [
            "http://hub.example.com",
            "http://localhost:3",
            "https://user:pw@hub.example.com",
            "https://hub.example.com/prefix",
        ] {
            assert!(
                save_with(&secrets, &paths, "X", refused, "t").is_err(),
                "{refused}"
            );
        }
        assert!(read_records(&paths).unwrap().is_empty());
        let kept = save_with(&secrets, &paths, "Dev", "http://127.0.0.1:8080/", "t").unwrap();
        assert_eq!(kept.url, "http://127.0.0.1:8080");
    }

    fn file_secrets() -> (tempfile::TempDir, Paths, Secrets) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let secrets = Secrets::of(&paths, desk_core::KeyStore::File);
        (dir, paths, secrets)
    }

    fn record(id: &str, url: &str) -> HubRecord {
        HubRecord {
            id: id.into(),
            label: "Acme".into(),
            url: url.into(),
        }
    }

    #[test]
    fn a_workspaces_address() {
        let (_dir, paths, secrets) = file_secrets();
        save_with(&secrets, &paths, "Acme", "https://a.b-c.example", "tok").unwrap();
        let tokens = || -> Vec<String> {
            let all = accounts_with(&paths, None, &secrets).unwrap();
            all.into_iter().map(|h| h.token).collect()
        };
        assert_eq!(tokens(), ["tok"]);
        for elsewhere in [
            "https://a-b.c.example",
            "https://a.b-c.example:8443",
            "http://127.0.0.1:9",
        ] {
            write_records(&paths, &[record("a-b-c-example", elsewhere)]).unwrap();
            assert_eq!(tokens(), [""], "{elsewhere}");
        }
        write_records(&paths, &[record("a-b-c-example", "https://A.b-c.example/")]).unwrap();
        assert_eq!(tokens(), ["tok"], "the same place, however it is written");
    }

    #[test]
    fn an_earlier_installs_workspaces() {
        let (_dir, paths, secrets) = file_secrets();
        let id = "a-example-com";
        secrets
            .set_account(&device_token_account(id), "tok")
            .unwrap();
        write_records(&paths, &[record(id, "https://a.example.com")]).unwrap();
        let token = || {
            accounts_with(&paths, None, &secrets).unwrap()[0]
                .token
                .clone()
        };
        assert_eq!(token(), "tok");
        write_records(&paths, &[record(id, "https://elsewhere.example")]).unwrap();
        assert_eq!(token(), "");
    }

    #[test]
    fn a_store_that_refuses_writes() {
        use desk_core::vault::{KeyOwner, Vault};
        use std::sync::atomic::Ordering;
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let store = std::sync::Arc::new(Counted::default());
        let hosts = ["a.example.com", "b.example.com", "c.example.com"];
        let records = hosts.map(|host| {
            let url = format!("https://{host}");
            let record = record(&id_for(&url).unwrap(), &url);
            let account = device_token_account(&record.id);
            store.items.lock().unwrap().insert(account, "tok".into());
            record
        });
        write_records(&paths, &records).unwrap();
        store.refuses.store(true, Ordering::SeqCst);
        let secrets = Secrets::Keyring(desk_core::Keyring::with(std::sync::Arc::new(
            Vault::new_as(dir.path(), store.clone(), KeyOwner::App),
        )));
        let tokens = || -> Vec<String> {
            let all = accounts_with(&paths, None, &secrets).unwrap();
            all.into_iter().map(|h| h.token).collect()
        };
        assert_eq!(tokens(), ["tok"; 3]);
        let first = store.calls.load(Ordering::SeqCst);
        assert_eq!(tokens(), ["tok"; 3]);
        assert_eq!(store.calls.load(Ordering::SeqCst), first);

        let [mut a, b, c] = records;
        a.url = "https://elsewhere.example".into();
        write_records(&paths, &[a, b, c]).unwrap();
        assert_eq!(tokens(), ["", "tok", "tok"]);

        store.refuses.store(false, Ordering::SeqCst);
        write_records(&paths, &[]).unwrap();
        save_with(
            &secrets,
            &paths,
            "Acme",
            "https://a.example.com:8443",
            "new",
        )
        .unwrap();
        assert_eq!(tokens(), ["new"]);
    }

    #[test]
    fn signing_in_again_at_a_new_address() {
        let (_dir, paths, secrets) = file_secrets();
        let at = "https://a.b-c.example";
        save_with(&secrets, &paths, "Acme", at, "tok").unwrap();
        write_records(&paths, &[record("a-b-c-example", "https://a-b.c.example")]).unwrap();
        assert!(!is_signed_in_at(&paths, &secrets, "https://a-b.c.example").unwrap());
        write_records(&paths, &[]).unwrap();
        save_with(&secrets, &paths, "Acme", "https://a-b.c.example", "new").unwrap();
        assert!(is_signed_in_at(&paths, &secrets, "https://a-b.c.example").unwrap());
        assert!(!is_signed_in_at(&paths, &secrets, at).unwrap());
        let hubs = accounts_with(&paths, None, &secrets).unwrap();
        assert_eq!((hubs.len(), hubs[0].token.as_str()), (1, "new"));
    }

    #[test]
    fn a_workspace_knows_desk_by_one_id_until_it_is_disconnected() {
        let (_dir, paths, secrets) = file_secrets();
        let at = "https://a.example.com";
        let id = lasting_id(&paths, at).unwrap();
        assert_eq!(id.len(), 32);
        assert_eq!(lasting_id(&paths, "https://A.example.com/").unwrap(), id);
        let other = lasting_id(&paths, "https://b.example.com").unwrap();
        assert_ne!(other, id);
        save_with(&secrets, &paths, "Acme", at, "tok").unwrap();
        forget_id(&paths, at).unwrap();
        assert_ne!(lasting_id(&paths, at).unwrap(), id);
        assert_eq!(lasting_id(&paths, "https://b.example.com").unwrap(), other);
    }

    #[test]
    fn a_workspace_knows_desk_by_another_id_once_it_is_another_persons() {
        let (_dir, paths, _) = file_secrets();
        let at = "https://a.example.com";
        let id = lasting_id(&paths, at).unwrap();
        asked_as_another(&paths, at, "K7Q2", "another").unwrap();
        assert_eq!(lasting_id(&paths, at).unwrap(), id);
        assert!(!is_another(&paths, at, "K7Q3"));
        assert!(is_another(&paths, "https://A.example.com/", "K7Q2"));
        became_another(&paths, at).unwrap();
        assert_eq!(lasting_id(&paths, at).unwrap(), "another");
        assert!(!is_another(&paths, at, "K7Q2"));
    }

    #[test]
    fn unreadable_ids_are_made_afresh() {
        let (_dir, paths, _) = file_secrets();
        let at = "https://a.example.com";
        std::fs::create_dir_all(&paths.root).unwrap();
        std::fs::write(ids_file(&paths), "{").unwrap();
        forget_id(&paths, at).unwrap();
        std::fs::write(ids_file(&paths), "[1]").unwrap();
        let id = lasting_id(&paths, at).unwrap();
        assert_eq!(lasting_id(&paths, at).unwrap(), id);
    }

    #[test]
    fn ids_asked_for_at_once_are_all_kept() {
        let (_dir, paths, _) = file_secrets();
        let at = |n: usize| format!("https://{n}.example.com");
        let ids: Vec<_> = std::thread::scope(|scope| {
            let paths = &paths;
            let asking: Vec<_> = (0..8)
                .map(|n| scope.spawn(move || lasting_id(paths, &at(n)).unwrap()))
                .collect();
            asking.into_iter().map(|a| a.join().unwrap()).collect()
        });
        for (n, id) in ids.iter().enumerate() {
            assert_eq!(&lasting_id(&paths, &at(n)).unwrap(), id);
        }
    }

    #[test]
    fn the_local_hub_is_not_a_record() {
        let (_dir, paths, secrets) = file_secrets();
        secrets
            .set_account(&device_token_account(LOCAL_HUB_ID), "local-device")
            .unwrap();
        write_records(&paths, &[record(LOCAL_HUB_ID, "https://elsewhere.example")]).unwrap();
        assert!(read_records(&paths).unwrap().is_empty());
        assert!(accounts_with(&paths, None, &secrets).unwrap().is_empty());
    }

    #[test]
    fn hub_ids_come_from_the_host() {
        assert_eq!(
            id_for("https://workforce.example.com").unwrap(),
            "workforce-example-com"
        );
        assert_eq!(
            id_for("https://hub.example.com:8443/x").unwrap(),
            "hub-example-com"
        );
        assert!(id_for("not a url").is_err());
    }

    /// The hub's own `hub_id_for_url` (`crates/desk` there) binds a Desk
    /// work link to the hub its address names by the same id: these are
    /// its test's vectors, and both must agree.
    #[test]
    fn hub_ids_agree_with_the_hubs_own_for_a_link() {
        for (url, id) in [
            ("https://workforce.example.com", "workforce-example-com"),
            ("https://hub.example.com:8443/x", "hub-example-com"),
            ("https://a.b-c.example", "a-b-c-example"),
            ("http://127.0.0.1:8080", "127-0-0-1"),
        ] {
            assert_eq!(id_for(url).unwrap(), id);
        }
    }

    #[test]
    fn pairing_an_address_again_replaces_its_token_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let secrets = Secrets::of(&paths, desk_core::KeyStore::File);
        let token = |id: &str| secrets.get_account(&device_token_account(id)).unwrap();
        save_with(&secrets, &paths, "Acme", "https://a.example.com", "first").unwrap();
        save_with(&secrets, &paths, "Other", "https://b.example.com", "other").unwrap();
        let again =
            save_with(&secrets, &paths, "Acme", "https://a.example.com/", "second").unwrap();
        assert_eq!(again.id, "a-example-com");
        let ids: Vec<_> = read_records(&paths)
            .unwrap()
            .into_iter()
            .map(|r| (r.id, r.label))
            .collect();
        assert_eq!(
            ids,
            [
                ("a-example-com".to_string(), "Acme".to_string()),
                ("b-example-com".to_string(), "Other".to_string())
            ]
        );
        assert_eq!(token("a-example-com").as_deref(), Some("second"));
        assert_eq!(token("b-example-com").as_deref(), Some("other"));
    }

    #[test]
    fn a_hub_elsewhere_never_takes_over_another_hubs_id() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let secrets = Secrets::of(&paths, desk_core::KeyStore::File);
        let token = |id: &str| secrets.get_account(&device_token_account(id)).unwrap();
        save_with(&secrets, &paths, "Ours", "https://a.b-c.example", "ours").unwrap();
        for elsewhere in ["https://a-b.c.example", "https://a.b-c.example:8443"] {
            assert_eq!(id_for(elsewhere).unwrap(), "a-b-c-example");
            assert!(
                save_with(&secrets, &paths, "Theirs", elsewhere, "theirs").is_err(),
                "{elsewhere}"
            );
        }
        let kept = read_records(&paths).unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].url, "https://a.b-c.example");
        assert_eq!(token("a-b-c-example").as_deref(), Some("ours"));
        // The same place, however it is written, is paired again in place.
        save_with(&secrets, &paths, "Ours", "https://A.b-c.example/", "again").unwrap();
        assert_eq!(token("a-b-c-example").as_deref(), Some("again"));
    }

    #[test]
    fn a_workspace_is_renamed_in_place_keeping_its_id_address_and_token() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        let secrets = Secrets::of(&paths, desk_core::KeyStore::File);
        save_with(
            &secrets,
            &paths,
            "Driftwork",
            "https://workforce.driftwerk.xyz",
            "tok",
        )
        .unwrap();
        let before = read_records(&paths).unwrap()[0].clone();
        let renamed = rename(&paths, &before.id, " Driftwerk ").unwrap();
        assert_eq!(renamed.label, "Driftwerk");
        let after = read_records(&paths).unwrap();
        assert_eq!(after.len(), 1);
        assert_eq!(
            (after[0].id.as_str(), after[0].url.as_str()),
            (before.id.as_str(), before.url.as_str())
        );
        assert_eq!(
            secrets
                .get_account(&device_token_account(&before.id))
                .unwrap()
                .as_deref(),
            Some("tok")
        );
        assert!(rename(&paths, &before.id, "  ").is_err());
        assert!(rename(&paths, &before.id, &"x".repeat(61)).is_err());
        assert!(rename(&paths, "nobody-example-com", "Acme").is_err());
        // A name the workspace gave itself is kept at most so long.
        let long = save_with(
            &secrets,
            &paths,
            &"y".repeat(200),
            "https://hub.globex.com",
            "tok2",
        )
        .unwrap();
        assert_eq!(long.label.chars().count(), LABEL_MAX);
    }

    #[test]
    fn a_pairing_is_gone_only_when_the_records_say_so() {
        let one = || {
            Ok(vec![HubRecord {
                id: "dw".into(),
                label: "Driftwerk".into(),
                url: "https://dw.example".into(),
            }])
        };
        assert!(still_paired(one(), "dw"));
        assert!(!still_paired(one(), "atlas"));
        // A read that failed (the file, or the keychain behind it) is no
        // word that the pairing went.
        assert!(still_paired(Err(eyre::eyre!("unreadable")), "dw"));
    }

    #[test]
    fn records_round_trip_without_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::at(dir.path());
        assert!(read_records(&paths).unwrap().is_empty());
        let r = HubRecord {
            id: "dw".into(),
            label: "Driftwerk".into(),
            url: "https://dw".into(),
        };
        write_records(&paths, std::slice::from_ref(&r)).unwrap();
        assert_eq!(read_records(&paths).unwrap(), vec![r]);
        assert!(
            !std::fs::read_to_string(paths.hubs())
                .unwrap()
                .contains("token")
        );
    }
}
