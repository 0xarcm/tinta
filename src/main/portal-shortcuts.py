#!/usr/bin/env python3
"""Persistent XDG GlobalShortcuts portal client for Tinta.

Keeps a single D-Bus session bus connection alive so xdg-desktop-portal keeps
the GlobalShortcuts session and delivers Activated/Deactivated signals for
true hold-to-talk and hands-free dictation on Wayland/X11.
"""

import argparse
import json
import os
import secrets
import signal
import sys

try:
    import gi
    gi.require_version('Gio', '2.0')
    gi.require_version('GLib', '2.0')
    from gi.repository import Gio, GLib
    try:
        gi.require_version('GLibUnix', '2.0')
        from gi.repository import GLibUnix
        _signal_add = GLibUnix.signal_add
    except Exception:
        _signal_add = GLib.unix_signal_add
except Exception as exc:
    print(json.dumps({'ev': 'err', 'msg': f'PyGObject Gio/GLib unavailable: {exc}'}), flush=True)
    sys.exit(2)


PORTAL_DEST = 'org.freedesktop.portal.Desktop'
PORTAL_PATH = '/org/freedesktop/portal/desktop'
PORTAL_GS = 'org.freedesktop.portal.GlobalShortcuts'
PORTAL_REQ = 'org.freedesktop.portal.Request'
PORTAL_SESSION = 'org.freedesktop.portal.Session'


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')
    sys.stdout.flush()


class PortalShortcuts:
    def __init__(self, trigger, shortcut_id='dictate', description='Tinta: Dictar por voz'):
        self.trigger = trigger
        self.shortcut_id = shortcut_id
        self.description = description
        self.loop = GLib.MainLoop()
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.sender = self.bus.get_unique_name()[1:].replace('.', '_')
        self.session_handle = None
        self.subs = []
        self.closing = False

    def _next_token(self, prefix):
        return f'{prefix}_{secrets.token_hex(6)}'

    def _req_path(self, token):
        return f'/org/freedesktop/portal/desktop/request/{self.sender}/{token}'

    def _subscribe_request(self, req_path, callback):
        sub_id = [None]

        def on_response(_conn, _sender, _path, _iface, _signal, params, _user_data):
            if sub_id[0] is not None:
                self.bus.signal_unsubscribe(sub_id[0])
                self.subs = [s for s in self.subs if s != sub_id[0]]
                sub_id[0] = None
            code, results = params.unpack()
            callback(code, results or {})

        sid = self.bus.signal_subscribe(
            PORTAL_DEST,
            PORTAL_REQ,
            'Response',
            req_path,
            None,
            Gio.DBusSignalFlags.NONE,
            on_response,
            None,
        )
        sub_id[0] = sid
        self.subs.append(sid)

    def _subscribe_shortcuts(self):
        def on_activated(_conn, _sender, _path, _iface, _signal, params, _user_data):
            sess, sid, ts, _opts = params.unpack()
            if sess == self.session_handle and sid == self.shortcut_id:
                emit({'ev': 'activated', 'id': sid, 'ts': int(ts)})

        def on_deactivated(_conn, _sender, _path, _iface, _signal, params, _user_data):
            sess, sid, ts, _opts = params.unpack()
            if sess == self.session_handle and sid == self.shortcut_id:
                emit({'ev': 'deactivated', 'id': sid, 'ts': int(ts)})

        def on_changed(_conn, _sender, _path, _iface, _signal, params, _user_data):
            sess, shortcuts = params.unpack()
            if sess != self.session_handle:
                return
            info = []
            for item_id, props in shortcuts or []:
                desc = props.get('trigger_description', '') if isinstance(props, dict) else ''
                info.append({'id': item_id, 'trigger_description': desc})
            emit({'ev': 'changed', 'shortcuts': info})

        for sig, fn in (
            ('Activated', on_activated),
            ('Deactivated', on_deactivated),
            ('ShortcutsChanged', on_changed),
        ):
            sid = self.bus.signal_subscribe(
                PORTAL_DEST,
                PORTAL_GS,
                sig,
                PORTAL_PATH,
                None,
                Gio.DBusSignalFlags.NONE,
                fn,
                None,
            )
            self.subs.append(sid)

    def _call_bind(self):
        bind_tok = self._next_token('tinta_bind')
        req_path = self._req_path(bind_tok)
        self._subscribe_request(req_path, self._on_bind_response)

        props = {
            'description': GLib.Variant('s', self.description),
        }
        if self.trigger:
            props['preferred_trigger'] = GLib.Variant('s', self.trigger)

        try:
            self.bus.call_sync(
                PORTAL_DEST,
                PORTAL_PATH,
                PORTAL_GS,
                'BindShortcuts',
                GLib.Variant('(oa(sa{sv})sa{sv})', (
                    self.session_handle,
                    [(self.shortcut_id, props)],
                    '',
                    {'handle_token': GLib.Variant('s', bind_tok)},
                )),
                None,
                Gio.DBusCallFlags.NONE,
                8000,
                None,
            )
        except Exception as exc:
            emit({'ev': 'err', 'msg': f'BindShortcuts failed: {exc}'})
            self.shutdown(1)

    def _on_bind_response(self, code, results):
        if code != 0:
            emit({
                'ev': 'err',
                'code': int(code),
                'msg': 'El usuario o el escritorio rechazó el atajo en el portal.' if code == 1 else f'BindShortcuts devolvió código {code}.',
            })
            self.shutdown(1)
            return

        shortcuts = results.get('shortcuts', []) if isinstance(results, dict) else []
        bound_desc = ''
        for item in shortcuts:
            if isinstance(item, (list, tuple)) and len(item) == 2 and item[0] == self.shortcut_id:
                meta = item[1] or {}
                if isinstance(meta, dict):
                    bound_desc = str(meta.get('trigger_description', '') or '')
        emit({
            'ev': 'ready',
            'trigger': self.trigger,
            'bound_desc': bound_desc,
            'session': self.session_handle,
        })

    def _on_create_response(self, code, results):
        if code != 0:
            emit({'ev': 'err', 'code': int(code), 'msg': f'CreateSession devolvió código {code}.'})
            self.shutdown(1)
            return
        sess = results.get('session_handle') if isinstance(results, dict) else None
        if not sess:
            emit({'ev': 'err', 'msg': 'CreateSession no devolvió session_handle.'})
            self.shutdown(1)
            return
        self.session_handle = str(sess)
        self._subscribe_shortcuts()
        emit({'ev': 'waiting', 'trigger': self.trigger})
        self._call_bind()

    def start(self):
        req_tok = self._next_token('tinta_req')
        sess_tok = self._next_token('tinta_sess')
        req_path = self._req_path(req_tok)
        self._subscribe_request(req_path, self._on_create_response)

        try:
            self.bus.call_sync(
                PORTAL_DEST,
                PORTAL_PATH,
                PORTAL_GS,
                'CreateSession',
                GLib.Variant('(a{sv})', ({
                    'handle_token': GLib.Variant('s', req_tok),
                    'session_handle_token': GLib.Variant('s', sess_tok),
                },)),
                None,
                Gio.DBusCallFlags.NONE,
                8000,
                None,
            )
        except Exception as exc:
            emit({'ev': 'err', 'msg': f'CreateSession failed: {exc}'})
            return 1

        # Watch stdin so we exit cleanly if parent Electron dies
        try:
            if not sys.stdin.closed and os.isatty(sys.stdin.fileno()) is False:
                chan = GLib.IOChannel.unix_new(sys.stdin.fileno())

                def on_stdin(_src, cond):
                    if cond & (GLib.IO_HUP | GLib.IO_ERR):
                        self.shutdown(0)
                        return False
                    status, line, _length, _term = chan.read_line()
                    if status == GLib.IOStatus.EOF:
                        self.shutdown(0)
                        return False
                    if line and line.strip() == 'QUIT':
                        self.shutdown(0)
                        return False
                    return True

                GLib.io_add_watch(chan, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, on_stdin)
        except Exception:
            pass

        def on_sig(_sig):
            self.shutdown(0)
            return False

        _signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, on_sig, signal.SIGTERM)
        _signal_add(GLib.PRIORITY_DEFAULT, signal.SIGINT, on_sig, signal.SIGINT)

        self.exit_code = 0
        self.loop.run()
        return self.exit_code

    def shutdown(self, exit_code=0):
        if self.closing:
            return
        self.closing = True
        self.exit_code = exit_code
        for sid in self.subs:
            try:
                self.bus.signal_unsubscribe(sid)
            except Exception:
                pass
        self.subs.clear()
        if self.session_handle:
            try:
                self.bus.call_sync(
                    PORTAL_DEST,
                    self.session_handle,
                    PORTAL_SESSION,
                    'Close',
                    None,
                    None,
                    Gio.DBusCallFlags.NONE,
                    1500,
                    None,
                )
            except Exception:
                pass
            self.session_handle = None
        if self.loop.is_running():
            self.loop.quit()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--trigger', default='')
    parser.add_argument('--id', default='dictate')
    parser.add_argument('--description', default='Tinta: Dictar por voz')
    args = parser.parse_args()
    app = PortalShortcuts(args.trigger, shortcut_id=args.id, description=args.description)
    sys.exit(app.start())


if __name__ == '__main__':
    main()
