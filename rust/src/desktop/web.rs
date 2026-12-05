use super::{Origin, Request};
use crossbeam_channel::Sender;
use gtk::prelude::*;
use javascriptcore::ValueExt;
use serde_json::{Value, json};
use webkit2gtk::SettingsExt;
use webkit2gtk::*;
use webkit2gtk::{
    UserContentInjectedFrames, UserContentManager, UserScript, UserScriptInjectionTime, WebContext,
    WebView,
};

pub fn create(tx: Sender<Request>) -> WebView {
    let context = WebContext::new_ephemeral();
    context.set_sandbox_enabled(true);
    if let Some(security) = context.security_manager() {
        security.register_uri_scheme_as_local("voxtux");
        security.register_uri_scheme_as_secure("voxtux");
        security.register_uri_scheme_as_cors_enabled("voxtux");
    }
    context.register_uri_scheme("voxtux", |request| {
        let path = request.path().unwrap_or_default();
        let asset: Option<(&[u8], &str)> = match path.as_str() {
            "/index.html" | "/" => {
                Some((include_bytes!("../../../src/ui/index.html"), "text/html"))
            }
            "/app.js" => Some((include_bytes!("../../../src/ui/app.js"), "text/javascript")),
            "/style.css" => Some((include_bytes!("../../../src/ui/style.css"), "text/css")),
            "/assets/icon.svg" => {
                Some((include_bytes!("../../../assets/icon.svg"), "image/svg+xml"))
            }
            _ => None,
        };
        if let Some((bytes, mime)) = asset {
            let stream = gio::MemoryInputStream::from_bytes(&glib::Bytes::from_static(bytes));
            request.finish(&stream, bytes.len() as i64, Some(mime));
        } else {
            request.finish_error(&mut glib::Error::new(
                gio::IOErrorEnum::NotFound,
                "Resource not found",
            ));
        }
    });
    let manager = UserContentManager::new();
    manager.register_script_message_handler("voxtux");
    manager.add_script(&UserScript::new(
        include_str!("bridge.js"),
        UserContentInjectedFrames::TopFrame,
        UserScriptInjectionTime::Start,
        &["voxtux://app/*"],
        &[],
    ));
    let view = WebView::builder()
        .web_context(&context)
        .user_content_manager(&manager)
        .build();
    if let Some(settings) = WebViewExt::settings(&view) {
        settings.set_enable_developer_extras(std::env::var("VOXTUX_TEST").as_deref() == Ok("1"));
        settings.set_enable_write_console_messages_to_stdout(
            std::env::var("VOXTUX_TEST").as_deref() == Ok("1"),
        );
        settings.set_allow_file_access_from_file_urls(false);
        settings.set_allow_universal_access_from_file_urls(false);
    }
    let weak = view.downgrade();
    manager.connect_script_message_received(Some("voxtux"), move |_, result| {
        let Some(view) = weak.upgrade() else {
            return;
        };
        if view.uri().as_deref() != Some("voxtux://app/index.html") {
            return;
        }
        let Some(value) = result.js_value() else {
            return;
        };
        let source = value.to_str();
        if source.len() > 65536 {
            return;
        }
        if let Ok(request) = serde_json::from_str::<Value>(&source)
            && let (Some(id), Some(action)) = (request["id"].as_u64(), request["action"].as_str())
        {
            // Enforce the allowlist in the native process as well as the
            // bridge: page JavaScript must never reach internal/test RPC.
            if ![
                "snapshot",
                "toggle",
                "finish",
                "cancel",
                "show-main",
                "settings",
                "copy",
                "copy-command",
                "remove",
                "export",
                "import",
                "data-folder",
                "microphone",
                "quit",
            ]
            .contains(&action)
            {
                respond(
                    &view,
                    Origin::Web(id),
                    json!({"ok":false,"error":"Unknown action"}),
                );
                return;
            }
            let _ = tx.send(Request {
                action: action.into(),
                value: request["value"].clone(),
                origin: Origin::Web(id),
            });
        }
    });
    view.connect_decide_policy(|_, decision, kind| {
        if (kind == webkit2gtk::PolicyDecisionType::NavigationAction
            || kind == webkit2gtk::PolicyDecisionType::NewWindowAction)
            && let Some(navigation) =
                decision.downcast_ref::<webkit2gtk::NavigationPolicyDecision>()
        {
            let allowed = navigation
                .navigation_action()
                .and_then(|a| a.request())
                .and_then(|r| r.uri())
                .is_some_and(|u| u == "voxtux://app/index.html");
            if !allowed {
                decision.ignore();
                return true;
            }
        }
        false
    });
    view.connect_permission_request(|_, request| {
        request.deny();
        true
    });
    view.connect_create(|_, _| None);
    view.load_uri("voxtux://app/index.html");
    view
}
pub fn evaluate(view: &WebView, script: &str) {
    view.evaluate_javascript(script, None, None, gio::Cancellable::NONE, |_| {});
}
pub fn respond(view: &WebView, origin: Origin, value: Value) {
    match origin {
        Origin::Web(id) => evaluate(view, &format!("window.__voxtuxReply?.({id},{value});")),
        Origin::Socket(tx) => {
            let _ = tx.send(value);
        }
        Origin::None => {}
    }
}
pub fn event(view: &WebView, name: &str, value: Value) {
    evaluate(
        view,
        &format!("window.__voxtuxEvent?.({},{});", json!(name), value),
    );
}
