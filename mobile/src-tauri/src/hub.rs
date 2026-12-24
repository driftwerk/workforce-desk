//! The page's requests and sockets to its computers' hubs, asked as Desk's
//! page asks them.

use std::sync::Arc;

use bytes::Bytes;
use desk_mobile_core::{Computers, Frame, Sockets, asks_for_desk, framed, listed_bytes};
use desk_mobile_link::Link;
use percent_encoding::percent_decode_str;
use tauri::State;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response};
use uuid::Uuid;

use crate::{Command, said};

fn header(request: &Request<'_>, name: &str) -> Option<String> {
    let value = request.headers().get(name)?.to_str().ok()?;
    let value = percent_decode_str(value).decode_utf8().ok()?;
    Some(value.into_owned())
}

fn asked(request: &Request<'_>, name: &str) -> Command<String> {
    header(request, name).ok_or_else(|| format!("The request has no {name}."))
}

/// The link to `hub`, for a page that asks for one of Desk's own paths there.
fn link(computers: &Computers, hub: Uuid, method: &str, path: &str) -> Command<Arc<Link>> {
    match asks_for_desk(method, path) {
        true => computers.link_to(hub).map_err(said),
        false => Err("The page may not ask a computer for that.".into()),
    }
}

fn body(request: &Request<'_>) -> Command<Vec<u8>> {
    match request.body() {
        InvokeBody::Raw(bytes) => Some(bytes.clone()),
        InvokeBody::Json(list) => listed_bytes(list),
    }
    .ok_or_else(|| "The request's body isn't bytes.".into())
}

#[tauri::command]
pub async fn hub_fetch(
    computers: State<'_, Arc<Computers>>,
    request: Request<'_>,
) -> Command<Response> {
    let hub: Uuid = asked(&request, "x-desk-hub")?.parse().map_err(said)?;
    let method = asked(&request, "x-desk-method")?;
    let path = asked(&request, "x-desk-path")?;
    let kind = header(&request, "x-desk-type");
    let bytes = Bytes::from(body(&request)?);
    let body = kind.as_deref().map(|kind| (kind, bytes));
    let link = link(&computers, hub, &method, &path)?;
    let answer = link.request(&method, &path, body).await.map_err(said)?;
    let kind = answer.content_type.as_deref();
    Ok(Response::new(framed(answer.status, kind, &answer.body)))
}

#[tauri::command]
pub async fn hub_socket_open(
    computers: State<'_, Arc<Computers>>,
    sockets: State<'_, Sockets>,
    hub: Uuid,
    path: String,
    events: Channel<InvokeResponseBody>,
) -> Command<u32> {
    let link = link(&computers, hub, "GET", &path)?;
    let gives = Box::new(move |frame| {
        let _ = events.send(match frame {
            Frame::Text(event) => InvokeResponseBody::Json(event),
            Frame::Binary(bytes) => InvokeResponseBody::Raw(bytes),
        });
    });
    Ok(sockets.open(link, path, gives))
}

#[tauri::command]
pub async fn socket_send(sockets: State<'_, Sockets>, request: Request<'_>) -> Command {
    let id: u32 = asked(&request, "x-desk-socket")?.parse().map_err(said)?;
    let bytes = body(&request)?;
    let frame = match asked(&request, "x-desk-frame")?.as_str() {
        "text" => Frame::Text(String::from_utf8(bytes).map_err(said)?),
        _ => Frame::Binary(bytes),
    };
    sockets.send(id, frame).await;
    Ok(())
}

#[tauri::command]
pub fn socket_ack(sockets: State<'_, Sockets>, id: u32, bytes: usize) {
    sockets.took(id, bytes);
}

#[tauri::command]
pub fn socket_close(sockets: State<'_, Sockets>, id: u32) {
    sockets.close(id);
}
