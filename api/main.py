import asyncio
import json
import logging
import os
import random
import re
import ssl
from collections import deque
from datetime import datetime
from pathlib import Path
from typing import Deque, Dict, Set, Tuple

from aiohttp import web
from paho.mqtt import client as mqtt_client
import africastalking

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent.parent


def _load_env_file(env_path: Path) -> None:
    """Load key=value pairs from a .env file into os.environ without overwriting existing vars."""
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding='utf-8').splitlines():
        line = raw_line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        key, value = line.split('=', 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_env_file(BASE_DIR / '.env')

PORT = int(os.environ.get('PORT', 8765))

MQTT_HOST = os.environ.get(
    'MQTT_HOST', 'e9be05c903b04cb8b46fbe4ce3b93efd.s1.eu.hivemq.cloud'
)

MQTT_PORT = int(os.environ.get('MQTT_PORT', 8883)) if os.environ.get('MQTT_HOST') else 8883
MQTT_USERNAME = os.environ.get('MQTT_USERNAME', '')
MQTT_PASSWORD = os.environ.get('MQTT_PASSWORD', '')
MQTT_CLIENT_ID = os.environ.get('MQTT_CLIENT_ID', f'kilimofly-api-{random.randint(10000, 999999)}')
MQTT_KEEPALIVE_S = int(os.environ.get('MQTT_KEEPALIVE_S', 60))
MQTT_TLS_ENABLED = os.environ.get('MQTT_TLS_ENABLED', 'true').lower() in ('1', 'true', 'yes', 'on')
MQTT_TOPIC_PREFIX = os.environ.get('MQTT_TOPIC_PREFIX', 'kilimofly').strip('/')

AFRICASTALKING_API_KEY = os.environ.get('AFRICASTALKING_API_KEY', '')
AFRICASTALKING_USERNAME = os.environ.get('AFRICASTALKING_USERNAME', '')
AFRICASTALKING_PHONE = os.environ.get('AFRICASTALKING_PHONE', '')

if AFRICASTALKING_API_KEY and AFRICASTALKING_USERNAME:
    try:
        africastalking.initialize(AFRICASTALKING_USERNAME, AFRICASTALKING_API_KEY)
        logger.info('Africa Talking initialized')
    except Exception as e:
        logger.warning(f'Failed to initialize Africa Talking: {e}')

def _topic(name: str) -> str:
    return f'{MQTT_TOPIC_PREFIX}/{name}' if MQTT_TOPIC_PREFIX else name


MOISTURE_TOPIC = os.environ.get('MQTT_MOISTURE_TOPIC', _topic('moisture'))
TEMPERATURE_TOPIC = os.environ.get('MQTT_TEMPERATURE_TOPIC', _topic('temperature'))
ALERTS_TOPIC = os.environ.get('MQTT_ALERTS_TOPIC', _topic('alerts'))
PUMP_TOPIC = os.environ.get('MQTT_PUMP_TOPIC', _topic('pump'))
HEATER_TOPIC = os.environ.get('MQTT_HEATER_TOPIC', _topic('heater'))
PUMP_COMMAND_TOPIC = os.environ.get('MQTT_PUMP_COMMAND_TOPIC', _topic('pump/cmd'))
HEATER_COMMAND_TOPIC = os.environ.get('MQTT_HEATER_COMMAND_TOPIC', _topic('heater/cmd'))
START_COMMAND_TOPIC = os.environ.get('MQTT_START_COMMAND_TOPIC', _topic('cmd'))
START_STATUS_TOPIC = os.environ.get('MQTT_START_STATUS_TOPIC', _topic('status'))
START_STATUS_TIMEOUT_S = 15
ACTUATOR_CONFIRM_TIMEOUT_S = 5

MQTT_TOPICS = {
    MOISTURE_TOPIC: 'moisture',
    TEMPERATURE_TOPIC: 'temperature',
    ALERTS_TOPIC: 'alerts',
    PUMP_TOPIC: 'pump',
    HEATER_TOPIC: 'heater',
}

MOISTURE_MIN = 60.0
MOISTURE_MAX = 70.0
TEMP_MIN = 27.0
TEMP_MAX = 33.0

thresholds: Dict[str, float] = {
    'moisture_min': MOISTURE_MIN,
    'moisture_max': MOISTURE_MAX,
    'temp_min': TEMP_MIN,
    'temp_max': TEMP_MAX,
}

current_values: Dict[str, str] = {
    'moisture': '--',
    'temperature': '--',
    'alerts': 'OK',
    'pump': 'OFF',
    'heater': 'OFF',
}

last_alert_sent: str = ''
last_mqtt_at: str = ''
value_logs: Deque[Dict[str, str]] = deque(maxlen=500)
incident_logs: Deque[Dict[str, object]] = deque(maxlen=200)
websocket_connections: Set[web.WebSocketResponse] = set()
mqtt_client_instance = None
main_loop: asyncio.AbstractEventLoop = None
startup_status_waiters = set()
startup_command_lock = None
actuator_status_waiters: Dict[str, Set[Tuple[str, asyncio.Future]]] = {
    'pump': set(),
    'heater': set(),
}
actuator_command_locks: Dict[str, asyncio.Lock] = {}


def get_mqtt_client() -> mqtt_client.Client:
    client = mqtt_client.Client(client_id=MQTT_CLIENT_ID)
    if MQTT_USERNAME:
        client.username_pw_set(MQTT_USERNAME, MQTT_PASSWORD)
    if MQTT_TLS_ENABLED:

        client.tls_set_context(ssl.create_default_context())
    client.on_connect = on_mqtt_connect
    client.on_message = on_mqtt_message
    return client


def on_mqtt_connect(client, userdata, flags, rc):
    if rc == 0:
        logger.info('Connected to MQTT broker')
        for topic in MQTT_TOPICS.keys():
            client.subscribe(topic, qos=1)
            logger.info(f'Subscribed to {topic}')
        client.subscribe(START_STATUS_TOPIC, qos=1)
        logger.info(f'Subscribed to {START_STATUS_TOPIC}')
    else:
        logger.error(f'MQTT connection failed with code {rc}')


def on_mqtt_message(client, userdata, msg):
    global last_mqtt_at
    try:
        topic = msg.topic
        value = msg.payload.decode('utf-8').strip()

        if topic == START_STATUS_TOPIC:
            logger.info(f'MQTT [startup status] ({topic}): {value}')
            if not msg.retain and main_loop and not main_loop.is_closed():
                def resolve_startup_status():
                    for waiter in tuple(startup_status_waiters):
                        if not waiter.done():
                            waiter.set_result(value)

                main_loop.call_soon_threadsafe(resolve_startup_status)
        elif topic in MQTT_TOPICS:
            feed_name = MQTT_TOPICS[topic]
            timestamp = datetime.now().isoformat()
            last_mqtt_at = timestamp
            current_values[feed_name] = value
            value_logs.append({
                'timestamp': timestamp,
                'topic': topic,
                'feed': feed_name,
                'value': value,
            })
            logger.info(f'MQTT [{feed_name}] ({topic}): {value}')

            message = json.dumps({
                'topic': feed_name,
                'value': value,
                'timestamp': timestamp
            })

            broadcast_to_websockets(message)

            if (
                feed_name in actuator_status_waiters
                and not msg.retain
                and main_loop
                and not main_loop.is_closed()
            ):
                main_loop.call_soon_threadsafe(_resolve_actuator_status, feed_name, value)

            if feed_name == 'alerts':
                handle_alert_change(value, timestamp)

    except Exception as e:
        logger.error(f'Error processing MQTT message: {e}')


def _resolve_actuator_status(target: str, value: str) -> None:
    normalized = value.strip().upper()
    for expected, waiter in tuple(actuator_status_waiters[target]):
        if expected == normalized and not waiter.done():
            waiter.set_result(value)


def handle_alert_change(new_alert: str, timestamp: str = ''):
    global last_alert_sent
    ts = timestamp or datetime.now().isoformat()
    normalized = (new_alert or 'OK').strip().upper()

    if normalized != last_alert_sent and normalized != 'OK':
        sms_sent = send_sms_alert(normalized)
        last_alert_sent = normalized
        incident = {
            'timestamp': ts,
            'state': normalized,
            'moisture': current_values.get('moisture', '--'),
            'temperature': current_values.get('temperature', '--'),
            'pump': current_values.get('pump', 'OFF'),
            'heater': current_values.get('heater', 'OFF'),
            'sms_sent': sms_sent,
        }
        incident_logs.append(incident)
        broadcast_to_websockets(json.dumps({'type': 'incident', 'data': incident}))
    elif normalized == 'OK':
        if last_alert_sent:
            incident = {
                'timestamp': ts,
                'state': 'OK',
                'moisture': current_values.get('moisture', '--'),
                'temperature': current_values.get('temperature', '--'),
                'pump': current_values.get('pump', 'OFF'),
                'heater': current_values.get('heater', 'OFF'),
                'sms_sent': False,
            }
            incident_logs.append(incident)
            broadcast_to_websockets(json.dumps({'type': 'incident', 'data': incident}))
        last_alert_sent = ''


def send_sms_alert(alert_message: str) -> bool:
    if not AFRICASTALKING_API_KEY or not AFRICASTALKING_USERNAME:
        logger.warning('Africa Talking not configured - SMS alerts disabled')
        return False

    try:
        sms = africastalking.SMS
        message = f'Kilimo Fly Alert: {alert_message}'
        result = sms.send(message, [AFRICASTALKING_PHONE])

        if result.get('SMSMessageData', {}).get('Recipients'):
            logger.info(f'SMS alert sent: {alert_message}')
            return True
        else:
            logger.error(f'SMS send failed: {result}')
            return False

    except Exception as e:
        logger.error(f'Error sending SMS: {e}')
        return False


async def _safe_send(ws: web.WebSocketResponse, message: str):
    try:
        if not ws.closed:
            await ws.send_str(message)
    except Exception as e:
        logger.error(f'Error broadcasting to WebSocket client: {e}')


def broadcast_to_websockets(message: str):
    global main_loop
    if main_loop and not main_loop.is_closed():
        for ws in list(websocket_connections):
            asyncio.run_coroutine_threadsafe(_safe_send(ws, message), main_loop)


async def health_handler(request: web.Request) -> web.Response:
    return web.Response(text='OK', content_type='text/plain')


async def logs_handler(request: web.Request) -> web.Response:
    entries = list(reversed(value_logs))
    limit_param = request.query.get('limit')
    if limit_param is not None:
        try:
            limit = max(0, int(limit_param))
            entries = entries[:limit]
        except ValueError:
            return web.json_response({'error': 'Invalid limit parameter'}, status=400)

    return web.json_response({
        'mqtt_connected': bool(mqtt_client_instance and mqtt_client_instance.is_connected()),
        'last_mqtt_at': last_mqtt_at,
        'current_values': dict(current_values),
        'thresholds': dict(thresholds),
        'count': len(entries),
        'logs': entries,
    })


async def config_handler(request: web.Request) -> web.Response:
    if request.method == 'GET':
        return web.json_response({'thresholds': dict(thresholds)})

    try:
        payload = await request.json()
    except Exception:
        return web.json_response({'error': 'Invalid JSON payload'}, status=400)

    try:
        m_min = float(payload.get('moisture_min', thresholds['moisture_min']))
        m_max = float(payload.get('moisture_max', thresholds['moisture_max']))
        t_min = float(payload.get('temp_min', thresholds['temp_min']))
        t_max = float(payload.get('temp_max', thresholds['temp_max']))
    except (TypeError, ValueError):
        return web.json_response({'error': 'Numeric threshold values required'}, status=400)

    if not (0 <= m_min < m_max <= 100) or not (20 <= t_min < t_max <= 40):
        return web.json_response({'error': 'Invalid threshold bounds'}, status=400)

    thresholds.update({
        'moisture_min': m_min,
        'moisture_max': m_max,
        'temp_min': t_min,
        'temp_max': t_max,
    })

    broadcast_to_websockets(json.dumps({'type': 'config', 'data': dict(thresholds)}))
    return web.json_response({'status': 'ok', 'thresholds': dict(thresholds)})


async def incidents_handler(request: web.Request) -> web.Response:
    return web.json_response({
        'count': len(incident_logs),
        'incidents': list(reversed(incident_logs)),
    })


async def actuator_handler(request: web.Request) -> web.Response:
    try:
        payload = await request.json()
    except Exception:
        return web.json_response({'error': 'Invalid JSON payload'}, status=400)

    target = str(payload.get('actuator', '')).strip().lower()
    state = str(payload.get('state', '')).strip().upper()
    if target not in ('pump', 'heater') or state not in ('ON', 'OFF'):
        return web.json_response({'error': 'Invalid actuator or state'}, status=400)

    topic = PUMP_COMMAND_TOPIC if target == 'pump' else HEATER_COMMAND_TOPIC
    if not mqtt_client_instance or not mqtt_client_instance.is_connected():
        return web.json_response({
            'status': 'unavailable',
            'message': 'MQTT broker not connected; command not dispatched to hardware.',
        }, status=503)

    async with actuator_command_locks[target]:
        waiter = asyncio.get_running_loop().create_future()
        pending_status = (state, waiter)
        actuator_status_waiters[target].add(pending_status)
        try:
            info = mqtt_client_instance.publish(topic, state, qos=1, retain=False)
            if info.rc != mqtt_client.MQTT_ERR_SUCCESS:
                return web.json_response({
                    'status': 'unavailable',
                    'message': 'Failed to publish actuator command.',
                }, status=503)

            try:
                await asyncio.wait_for(waiter, timeout=ACTUATOR_CONFIRM_TIMEOUT_S)
            except asyncio.TimeoutError:
                return web.json_response({
                    'status': 'timeout',
                    'message': f'Hardware did not confirm the {target} {state} command.',
                }, status=504)
        except Exception as e:
            logger.error(f'Failed to publish actuator command: {e}')
            return web.json_response({
                'status': 'unavailable',
                'message': 'Failed to communicate with hardware.',
            }, status=503)
        finally:
            actuator_status_waiters[target].discard(pending_status)

    timestamp = datetime.now().isoformat()
    return web.json_response({'status': 'ok', 'actuator': target, 'state': state, 'timestamp': timestamp})


def _status_reports_error(status: str) -> bool:
    try:
        parsed = json.loads(status)
    except json.JSONDecodeError:
        parsed = None

    if isinstance(parsed, dict):
        error = parsed.get('error')
        if isinstance(error, str) and error.strip().lower() in ('false', 'none', 'null', 'no error'):
            error = None
        if error not in (None, False, '', 0):
            return True
        return any(
            isinstance(parsed.get(field), str) and _status_reports_error(parsed[field])
            for field in ('status', 'message')
        )

    normalized = parsed.strip().lower() if isinstance(parsed, str) else status.strip().lower()
    normalized = re.sub(r'\b(no|without)\s+(error|errors|failed|failure|failures)\b', '', normalized)
    return bool(re.search(r'\b(error|failed|failure)\b', normalized))


async def start_hardware_handler(request: web.Request) -> web.Response:
    if not mqtt_client_instance or not mqtt_client_instance.is_connected():
        return web.json_response({
            'status': 'unavailable',
            'message': 'MQTT broker not connected; startup command was not sent.',
        }, status=503)

    async with startup_command_lock:
        loop = asyncio.get_running_loop()
        status_waiter = loop.create_future()
        startup_status_waiters.add(status_waiter)
        try:
            info = mqtt_client_instance.publish(
                START_COMMAND_TOPIC, 'run', qos=0, retain=False,
            )
            if info.rc != mqtt_client.MQTT_ERR_SUCCESS:
                return web.json_response({
                    'status': 'unavailable',
                    'message': 'Failed to send the hardware startup command.',
                }, status=503)

            try:
                status = await asyncio.wait_for(status_waiter, timeout=START_STATUS_TIMEOUT_S)
            except asyncio.TimeoutError:
                return web.json_response({
                    'status': 'timeout',
                    'message': 'No startup status response received from hardware.',
                }, status=504)
        except Exception as e:
            logger.error(f'Failed to start hardware: {e}')
            return web.json_response({
                'status': 'unavailable',
                'message': 'Failed to communicate with hardware.',
            }, status=503)
        finally:
            startup_status_waiters.discard(status_waiter)

    if _status_reports_error(status):
        return web.json_response({
            'status': 'error',
            'message': status,
        }, status=502)
    return web.json_response({'status': 'ok', 'message': status})


async def manifest_handler(request: web.Request) -> web.Response:
    path = BASE_DIR / 'manifest.json'
    if path.exists():
        return web.FileResponse(path, headers={'Content-Type': 'application/manifest+json'})
    return web.Response(status=404)


async def sw_handler(request: web.Request) -> web.Response:
    path = BASE_DIR / 'sw.js'
    if path.exists():
        return web.FileResponse(path, headers={'Content-Type': 'application/javascript'})
    return web.Response(status=404)


async def index_handler(request: web.Request) -> web.Response:
    index_path = BASE_DIR / 'index.html'
    if not index_path.exists():
        index_path = Path.cwd() / 'index.html'
    if index_path.exists():
        return web.FileResponse(index_path)
    return web.Response(text='KilimoFly Dashboard backend is running.', content_type='text/plain')


async def websocket_handler(request: web.Request) -> web.WebSocketResponse:
    ws = web.WebSocketResponse()
    await ws.prepare(request)

    websocket_connections.add(ws)
    logger.info(f'WebSocket client connected from {request.remote}')

    try:
        await ws.send_str(json.dumps({
            'type': 'init',
            'data': current_values,
            'thresholds': dict(thresholds),
            'incidents': list(reversed(incident_logs)),
            'logs': list(value_logs)[-120:],
            'last_mqtt_at': last_mqtt_at,
            'mqtt_connected': bool(mqtt_client_instance and mqtt_client_instance.is_connected()),
        }))

        async for _ in ws:
            pass
    except Exception as e:
        logger.debug(f'WebSocket client error: {e}')
    finally:
        websocket_connections.discard(ws)
        logger.info('WebSocket client disconnected')

    return ws


async def on_startup(app: web.Application):
    global main_loop, mqtt_client_instance, startup_command_lock, actuator_command_locks
    main_loop = asyncio.get_running_loop()
    startup_command_lock = asyncio.Lock()
    actuator_command_locks = {
        'pump': asyncio.Lock(),
        'heater': asyncio.Lock(),
    }

    if not MQTT_USERNAME or not MQTT_PASSWORD:
        logger.warning('MQTT_USERNAME or MQTT_PASSWORD is not set; HiveMQ authentication will fail')

    mqtt_client_instance = get_mqtt_client()
    try:
        logger.info(f'Connecting to MQTT broker at {MQTT_HOST}:{MQTT_PORT}...')
        # Asynchronous connection lets Paho automatically retry after a
        # transient DNS/network failure without blocking the aiohttp startup.
        mqtt_client_instance.connect_async(MQTT_HOST, MQTT_PORT, MQTT_KEEPALIVE_S)
        mqtt_client_instance.loop_start()
    except Exception as e:
        logger.error(f'Failed to connect to MQTT broker: {e}')


async def on_cleanup(app: web.Application):
    global mqtt_client_instance
    if mqtt_client_instance:
        logger.info('Disconnecting from MQTT broker...')
        try:
            mqtt_client_instance.loop_stop()
            mqtt_client_instance.disconnect()
        except Exception as e:
            logger.error(f'Error disconnecting MQTT client: {e}')

    for ws in list(websocket_connections):
        try:
            await ws.close()
        except Exception:
            pass


def create_app() -> web.Application:
    app = web.Application()
    app.router.add_get('/', index_handler)
    app.router.add_get('/index.html', index_handler)
    app.router.add_get('/manifest.json', manifest_handler)
    app.router.add_get('/sw.js', sw_handler)
    app.router.add_get('/health', health_handler)
    app.router.add_get('/api/logs', logs_handler)
    app.router.add_get('/api/config', config_handler)
    app.router.add_post('/api/config', config_handler)
    app.router.add_get('/api/incidents', incidents_handler)
    app.router.add_post('/api/actuator', actuator_handler)
    app.router.add_post('/api/hardware/start', start_hardware_handler)
    app.router.add_get('/ws', websocket_handler)

    scripts_dir = BASE_DIR / 'scripts'
    if scripts_dir.exists():
        app.router.add_static('/scripts', scripts_dir)

    style_dir = BASE_DIR / 'style'
    if style_dir.exists():
        app.router.add_static('/style', style_dir)

    assets_dir = BASE_DIR / 'assets'
    if assets_dir.exists():
        app.router.add_static('/assets', assets_dir)

    css_dir = BASE_DIR / 'css'
    if css_dir.exists():
        app.router.add_static('/css', css_dir)
    elif style_dir.exists():
        app.router.add_static('/css', style_dir)

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


def main():
    app = create_app()
    logger.info(f'Starting KilimoFly server on 0.0.0.0:{PORT}')
    web.run_app(app, host='0.0.0.0', port=PORT)


if __name__ == '__main__':
    main()
