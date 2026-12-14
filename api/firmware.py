# Kilimo Fly - exhibition demo (Raspberry Pi Pico W, MicroPython)
#
# A run can be started two ways:
#   - the physical button on the device
#   - the dashboard, by publishing 'run' to kilimofly/cmd on HiveMQ
# One run:
#   logo -> sensor reading -> insight on OLED -> dashboard publish ->
#   pump (relay) / heater (relay) correction -> settle countdown -> re-read -> result
# Manual relay commands use pump/cmd and heater/cmd, with automatic safety timeouts.
# Between runs the OLED shows an attract screen, and WiFi/MQTT are kept alive.
# Display: 1.5" 128x128 monochrome OLED (SH1107) over I2C
#
# Needs on the Pico: main.py, kilimowifi.py, sh1107.py, lib/umqtt/simple.py
# Install umqtt once from the REPL:  import mip; mip.install('umqtt.simple')

import network
import random
import ssl
import kilimowifi  # holds the WiFi ssid/password (and a blocking connect())
from umqtt.simple import MQTTClient
from machine import Pin, ADC, I2C
import onewire, ds18x20, time
import framebuf
from time import sleep

# ---------- QUICK SWITCHES: set to False if that hardware isn't connected ----------
PUMP_PRESENT = True        # False = no pump/relay fitted, so LOW MOISTURE becomes alert-only
HEATER_PRESENT = True      # False = no heater fitted, so LOW TEMP becomes alert-only

# ---------- HiveMQ Cloud ----------
MQTT_SERVER = 'e9be05c903b04cb8b46fbe4ce3b93efd.s1.eu.hivemq.cloud'
MQTT_PORT = 8883                      # TLS only
MQTT_USER = 'kiliflymq'
MQTT_PASSWORD = 'fly12345'
MQTT_CLIENT_ID = 'kilimofly-device-01'  # must be unique: the dashboard needs a different one
MQTT_KEEPALIVE_S = 60                 # short keepalive + periodic ping, see mqtt_keepalive()

BASE = 'kilimofly/'
MOISTURE_TOPIC = BASE + 'moisture'
TEMPERATURE_TOPIC = BASE + 'temperature'
ALERTS_TOPIC = BASE + 'alerts'
PUMP_TOPIC = BASE + 'pump'
HEATER_TOPIC = BASE + 'heater'
PUMP_COMMAND_TOPIC = BASE + 'pump/cmd'
HEATER_COMMAND_TOPIC = BASE + 'heater/cmd'
COMMAND_TOPIC = BASE + 'cmd'      # dashboard -> Pico: payload 'run'
STATUS_TOPIC = BASE + 'status'    # Pico -> dashboard: online/offline/running:x/done/cooldown:N/error

# ---------- Display settings ----------
OLED_ADDR = 0x3c
OLED_ROTATE = 0
OLED_CONTRAST = 200

# ---------- Calibration & thresholds ----------
DRY_VALUE = 38000
WET_VALUE = 33000

MOISTURE_MIN = 60.0
MOISTURE_MAX = 70.0
TEMP_MIN = 27.0
TEMP_MAX = 33.0

# ---------- Demo timing (tune on the bench) ----------
LOGO_S = 2                 # logo splash at the start of each run
SETTLE_S = 5               # wait after actuating, before each re-read. Too short and the loop
                           # re-reads before the water reaches the probe, then over-doses
RESULT_HOLD_S = 5          # how long the final result stays on screen
MAX_CORRECTION_CYCLES = 3  # per run: how many times it will re-check and correct again
                           # while still out of range, then stop
MAX_TOTAL_PUMP_S = 30      # hard cap on total pump run time per run (flood guard).
                           # 30 s = 3 doses of 10 s. Lower it if your reservoir is small
MIN_RUN_INTERVAL_MS = 20000  # minimum time between run starts (stops repeated dashboard clicks
                             # from running the pump back to back)
WIFI_BOOT_TIMEOUT_S = 15   # give up on WiFi at boot after this long and continue offline
WIFI_RETRY_EVERY_S = 20    # idle: kick off a reconnect this often while WiFi is down
MQTT_TASK_EVERY_S = 30     # idle: MQTT ping (or reconnect) this often

# ---------- Pump / heater relay settings ----------
PUMP_PIN_NUM = 19          # GPIO wired to the pump relay module's IN pin
PUMP_ACTIVE_LOW = True     # most 5V relay modules energise when IN is pulled LOW
PUMP_USE_OPEN_DRAIN = True # active-low only: release the pin for OFF instead of driving 3.3V HIGH
PUMP_DOSE_S = 10           # one fixed dose per correction cycle
MAX_PUMP_RUN_S = 15        # hard cap on any single pump run, whatever PUMP_DOSE_S says

HEATER_PIN_NUM = 20        # GPIO wired to the heater relay module's IN pin
HEATER_ACTIVE_LOW = True
HEATER_USE_OPEN_DRAIN = True
MAX_HEATER_ON_S = 90       # hard cap on continuous heater on-time per run (safety)


def make_relay_pin(pin_num, active_low, use_open_drain):
    if active_low and use_open_drain:
        return Pin(pin_num, Pin.OPEN_DRAIN, value=1)  # value 1 = released = relay OFF
    return Pin(pin_num, Pin.OUT, value=1 if active_low else 0)


# Created first so the relays are released as early as possible after boot.
pump = make_relay_pin(PUMP_PIN_NUM, PUMP_ACTIVE_LOW, PUMP_USE_OPEN_DRAIN) if PUMP_PRESENT else None
heater = make_relay_pin(HEATER_PIN_NUM, HEATER_ACTIVE_LOW, HEATER_USE_OPEN_DRAIN) if HEATER_PRESENT else None


def pump_on():
    if pump is not None:
        pump.value(0 if PUMP_ACTIVE_LOW else 1)


def pump_off():
    if pump is not None:
        pump.value(1 if PUMP_ACTIVE_LOW else 0)


def heater_on():
    if heater is not None:
        heater.value(0 if HEATER_ACTIVE_LOW else 1)


def heater_off():
    if heater is not None:
        heater.value(1 if HEATER_ACTIVE_LOW else 0)


def run_pump(seconds):
    seconds = min(seconds, MAX_PUMP_RUN_S)
    pump_on()
    try:
        demo_sleep(seconds)
    finally:
        pump_off()


# ---------- Other hardware setup ----------
MOSFET_PIN_NUM = 21
BUTTON_PIN_NUM = 8

mosfet = Pin(MOSFET_PIN_NUM, Pin.OUT, value=1)  # sensor power stays ON
button = Pin(BUTTON_PIN_NUM, Pin.IN, Pin.PULL_DOWN)  # pressed = HIGH

ds_pin = Pin(16)
ds_sensor = ds18x20.DS18X20(onewire.OneWire(ds_pin))
roms = ds_sensor.scan()
print('Found DS devices:', roms)
if not roms:
    print('WARNING: no DS18B20 found - check wiring/pull-up resistor')

moist = ADC(Pin(27))

i2c = I2C(0, scl=Pin(5), sda=Pin(4), freq=400000, timeout=1000000)
print('I2C devices:', [hex(a) for a in i2c.scan()])

import sh1107
oled = sh1107.SH1107_I2C(128, 128, i2c, address=OLED_ADDR, rotate=OLED_ROTATE)
oled.sleep(False)
oled.contrast(OLED_CONTRAST)
WHITE, GRAY = 1, 1

SCREEN_W = 128
SCREEN_H = 128

kb_logo = bytearray(
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x06\x00\x00\x00\x00\x30\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0f\x80\x00\x00\x00\x7c\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x1f\x80\x07\xf8\x00\xfc\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x1f\x80\x1c\x1e\x00\xfc\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x1f\x80\x30\x03\x00\xfc\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0f\x00\x61\xc1\x80\x78\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x07\x00\x07\xf8\x00\x38\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0c\x1c\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x1f\xe0\x00\x04\x01\xfc\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x3f\xe7\x01\xc0\x7b\xfe\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x3f\xe7\xc1\xe1\xfb\xfe\x00\x73\xbb\x18\x00\x00\x00\x00\x00\x00\x3f\xe7\xe3\xe3\xfb\xfe\x00\x77\x33\x18\x00\x00\x00\x00\x00'
    b'\x00\x3f\xe7\xf9\xe7\xfb\xfe\x00\x7e\x33\x19\x11\x83\x00\x00\x00\x00\x38\xe7\x18\xce\x7b\xce\x00\x7e\x3b\x19\xff\xcf\xc0\x00\x00'
    b'\x00\x38\x64\x1c\x1e\x1b\x0e\x00\x7c\x3b\x19\xff\xdf\xc0\x00\x00\x00\x38\x24\x1e\x1e\x0a\x0e\x00\x7e\x3b\x19\x9d\xdc\xe0\x00\x00'
    b'\x00\x3c\x00\x3e\x3e\x00\x0e\x00\x77\x3b\x19\x9c\xdc\xe0\x00\x00\x00\x3e\x00\x7e\x3f\x80\x1e\x00\x77\x3b\x99\x9c\xdf\xc0\x00\x00'
    b'\x00\x3f\x03\xff\x3f\xf0\x7e\x00\x73\xbb\xd9\x9d\xcf\xc0\x00\x00\x00\x3f\xe7\xff\x7f\xf9\xfe\x00\x21\x91\x89\x08\x83\x00\x00\x00'
    b'\x00\x3f\xe7\xff\x7f\xfb\xfe\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x3f\xe7\xff\x7f\xfb\xfe\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x20\x00\x00\x00'
    b'\x00\x1f\xff\xff\x3f\xff\xfe\x00\x7f\x00\x00\x1c\xf0\x00\x00\x00\x00\x1f\xff\xff\x3f\xff\xfe\x00\x7f\x80\x00\x1c\xf0\x00\x00\x00'
    b'\x00\x1e\x7e\x7e\x3f\xbf\xbc\x00\x73\x80\x01\x09\xc0\x00\x00\x00\x00\x0e\x00\x3c\x1f\x00\x1c\x00\x73\x39\x9f\xdd\xee\x70\x00\x00'
    b'\x00\x0e\x7e\x7d\x4f\x1f\x38\x00\x7f\x39\x9f\xdd\xfe\x70\x00\x00\x00\x0f\xff\xfb\x67\xff\xf8\x00\x7f\xb9\x99\xdd\xce\x70\x00\x00'
    b'\x00\x07\xff\xe7\x33\xff\xf0\x00\x73\xb9\x99\xdc\xce\x70\x00\x00\x00\x03\xe7\x8e\x3c\xf9\xf0\x00\x7f\xbf\x99\xdc\xcf\xf0\x00\x00'
    b'\x00\x03\xc0\x3e\x9f\x01\xe0\x00\x7f\xbf\xd9\xdd\xc7\xf0\x00\x00\x00\x01\xe7\xfc\xdf\xf1\xc0\x00\x3c\x1c\x98\x88\xc3\x30\x00\x00'
    b'\x00\x00\xff\xf9\xe7\xff\xc0\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x7f\x83\xf0\xff\x80\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x3f\x8f\xf8\x7f\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x1f\x9f\x3c\x7c\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x07\xfe\x3f\xf8\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x03\xff\x3f\xe0\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\xff\xff\x80\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0f\xfc\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00'
    b'\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00')

LOGO_W = 128
LOGO_H = 64
fb_kb_logo = framebuf.FrameBuffer(kb_logo, LOGO_W, LOGO_H, framebuf.MONO_HLSB)

# ---------- Connection state (read by the display) ----------
wlan = network.WLAN(network.STA_IF)
wifi_connected = False
mqtt_connected = False
mqtt_client = None
remote_run_requested = False   # set by an incoming 'run' command, read by idle_loop()
manual_actuator_commands = {'pump': None, 'heater': None}
manual_actuator_deadlines = {'pump': None, 'heater': None}
demo_running = False


# ---------- Drawing helpers ----------
def draw_bitmap(display, source_fb, x_offset, y_offset, width, height):
    for y in range(height):
        for x in range(width):
            display.pixel(x + x_offset, y + y_offset, WHITE if source_fb.pixel(x, y) else 0)


def hline(x, y, w, col):
    oled.line(x, y, x + w - 1, y, col)


def fill_rect(x, y, w, h, col):
    for yy in range(y, y + h):
        hline(x, yy, w, col)


def outline_rect(x, y, w, h, col):
    oled.line(x, y, x + w - 1, y, col)
    oled.line(x, y + h - 1, x + w - 1, y + h - 1, col)
    oled.line(x, y, x, y + h - 1, col)
    oled.line(x + w - 1, y, x + w - 1, y + h - 1, col)


def show_status_screen(lines, duration_s=None):
    """Shows a small status message on its own screen."""
    oled.fill(0)
    oled.text('Kilimo Fly', (SCREEN_W - 10 * 8) // 2, 0, WHITE)
    hline(0, 10, SCREEN_W, GRAY)
    y = 30
    for line in lines:
        oled.text(line[:16], 0, y, WHITE)
        y += 12
    oled.show()
    if duration_s:
        if demo_running:
            demo_sleep(duration_s)
        else:
            sleep(duration_s)


def show_logo():
    oled.fill(0)
    draw_bitmap(oled, fb_kb_logo, 0, (SCREEN_H - LOGO_H) // 2, LOGO_W, LOGO_H)
    oled.show()
    demo_sleep(LOGO_S)


BAR_X = 0
BAR_Y = 48
BAR_W = 128
BAR_H = 12


def draw_moisture_bar(moisture):
    outline_rect(BAR_X, BAR_Y, BAR_W, BAR_H, WHITE)
    inner_w = BAR_W - 2
    if moisture is not None:
        fill_w = int(inner_w * max(0.0, min(moisture, 100.0)) / 100)
        if fill_w > 0:
            fill_rect(BAR_X + 1, BAR_Y + 1, fill_w, BAR_H - 2, WHITE)
    for limit in (MOISTURE_MIN, MOISTURE_MAX):
        tx = BAR_X + 1 + int(inner_w * limit / 100)
        oled.line(tx, BAR_Y - 4, tx, BAR_Y - 1, WHITE)
        oled.line(tx, BAR_Y + BAR_H, tx, BAR_Y + BAR_H + 3, WHITE)
    oled.text('goal {:.0f}-{:.0f}%'.format(MOISTURE_MIN, MOISTURE_MAX), 0, BAR_Y + BAR_H + 6, GRAY)


def draw_status_dots():
    """Two squares in the top-right corner: filled = connected, hollow = not.
    Left = WiFi, right = MQTT."""
    wifi_x, mqtt_x, dot_y, dot_size = 108, 118, 1, 8
    if wifi_connected:
        fill_rect(wifi_x, dot_y, dot_size, dot_size, WHITE)
    else:
        outline_rect(wifi_x, dot_y, dot_size, dot_size, WHITE)
    if mqtt_connected:
        fill_rect(mqtt_x, dot_y, dot_size, dot_size, WHITE)
    else:
        outline_rect(mqtt_x, dot_y, dot_size, dot_size, WHITE)


def update_display(moisture, temp, alerts, action_lines=None):
    """Main readings screen. action_lines (max 2 short strings) go in the bottom strip."""
    oled.fill(0)
    oled.text('Kilimo Fly', (SCREEN_W - 10 * 8) // 2, 0, WHITE)
    draw_status_dots()
    hline(0, 10, SCREEN_W, GRAY)

    moisture_str = 'Moisture: {}%'.format(moisture) if moisture is not None else 'Moist: --'
    oled.text(moisture_str, 0, 18, WHITE)

    temp_str = 'Temp: {:.1f}C'.format(temp) if temp is not None else 'Temp: --'
    oled.text(temp_str, 0, 30, WHITE)

    draw_moisture_bar(moisture)

    if alerts:
        for i, alert in enumerate(alerts):
            y = 84 + i * 14
            fill_rect(0, y, SCREEN_W, 12, WHITE)
            oled.text(alert[:15], 4, y + 2, 0)
    else:
        oled.text('Status: OK', 0, 88, WHITE)

    if action_lines:
        y = 112
        for line in action_lines[:2]:
            oled.text(line[:16], 0, y, WHITE)
            y += 8

    oled.show()


def draw_attract():
    """Idle screen shown between demo runs."""
    oled.fill(0)
    oled.text('Kilimo Fly', (SCREEN_W - 10 * 8) // 2, 0, WHITE)
    draw_status_dots()
    hline(0, 10, SCREEN_W, GRAY)
    draw_bitmap(oled, fb_kb_logo, 0, 24, LOGO_W, LOGO_H)
    oled.text('PRESS THE BUTTON to START DEMO', 0, 100, WHITE)
    oled.text('or use dashboard', 0, 112, WHITE)
    oled.show()


# ---------- Sensing ----------
def moisture_percent(raw_value, dry_value=DRY_VALUE, wet_value=WET_VALUE):
    raw_value = max(min(raw_value, dry_value), wet_value)
    percent = (dry_value - raw_value) / (dry_value - wet_value) * 100
    return round(percent, 1)


def read_moisture_raw(samples=10):
    """Average a few ADC samples so one noisy reading can't flip an alert on stage."""
    total = 0
    for _ in range(samples):
        total += moist.read_u16()
        time.sleep_ms(5)
    return total // samples


def read_temperature():
    if not roms:
        return None
    ds_sensor.convert_temp()
    time.sleep_ms(750)
    return ds_sensor.read_temp(roms[0])


def take_reading():
    raw = read_moisture_raw()
    moisture = moisture_percent(raw)
    temp = read_temperature()
    return raw, moisture, temp


def build_alerts(moisture, temp):
    alerts = []
    if moisture is not None:
        if moisture < MOISTURE_MIN:
            alerts.append('LOW MOISTURE')
        elif moisture > MOISTURE_MAX:
            alerts.append('HIGH MOISTURE')
    if temp is not None:
        if temp < TEMP_MIN:
            alerts.append('LOW TEMP')
        elif temp > TEMP_MAX:
            alerts.append('HIGH TEMP')
    return alerts


# ---------- WiFi ----------
def wifi_connect_boot():
    """Connects at boot but gives up after WIFI_BOOT_TIMEOUT_S so a missing hotspot
    can't freeze the whole device."""
    global wifi_connected
    ssid = getattr(kilimowifi, 'ssid', None)
    if ssid is None:
        kilimowifi.connect()
    else:
        wlan.active(True)
        wlan.connect(ssid, getattr(kilimowifi, 'password', ''))
        start = time.ticks_ms()
        while not wlan.isconnected() and time.ticks_diff(time.ticks_ms(), start) < WIFI_BOOT_TIMEOUT_S * 1000:
            time.sleep_ms(250)
    wifi_connected = wlan.isconnected()
    if wifi_connected:
        print('WiFi connected, IP:', wlan.ifconfig()[0])
    else:
        print('WiFi failed, status:', wlan.status())
    return wifi_connected


def wifi_kick():
    """Starts a reconnect attempt. wlan.connect() returns immediately, so this never blocks."""
    ssid = getattr(kilimowifi, 'ssid', None)
    if ssid is None:
        return
    try:
        wlan.active(True)
        wlan.connect(ssid, getattr(kilimowifi, 'password', ''))
    except Exception as e:
        print('WiFi retry failed:', e)


# ---------- MQTT (HiveMQ Cloud over TLS) ----------
def on_message(topic, msg):
    global remote_run_requested
    print('MQTT in:', topic, msg)
    if topic == COMMAND_TOPIC.encode() and msg.strip().lower() == b'run':
        remote_run_requested = True
        return

    if topic == PUMP_COMMAND_TOPIC.encode():
        actuator = 'pump'
    elif topic == HEATER_COMMAND_TOPIC.encode():
        actuator = 'heater'
    else:
        return

    if demo_running:
        print('Ignoring manual {} command while automatic run is active'.format(actuator))
        return

    state = msg.strip().upper()
    if state in (b'ON', b'OFF'):
        manual_actuator_commands[actuator] = state.decode()
    else:
        print('Ignoring invalid {} command: {}'.format(actuator, msg))


def make_ssl():
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.verify_mode = ssl.CERT_NONE   # encrypted, but the server certificate isn't checked
    return ctx


def mqtt_drop():
    """Forget the client and close its socket so failed connections don't leak memory."""
    global mqtt_client, mqtt_connected
    if mqtt_client is not None:
        try:
            mqtt_client.sock.close()
        except Exception:
            pass
    mqtt_client = None
    mqtt_connected = False


def mqtt_connect():
    global mqtt_client, mqtt_connected
    mqtt_drop()
    try:
        mqtt_client = MQTTClient(MQTT_CLIENT_ID, MQTT_SERVER, port=MQTT_PORT,
                                 user=MQTT_USER, password=MQTT_PASSWORD,
                                 keepalive=MQTT_KEEPALIVE_S, ssl=make_ssl())
        mqtt_client.set_callback(on_message)
        # If the Pico loses power or WiFi, the broker announces 'offline' for us
        mqtt_client.set_last_will(STATUS_TOPIC, 'offline', retain=True)
        mqtt_client.connect()
        mqtt_client.subscribe(COMMAND_TOPIC)          # re-subscribed on every reconnect
        mqtt_client.subscribe(PUMP_COMMAND_TOPIC)
        mqtt_client.subscribe(HEATER_COMMAND_TOPIC)
        mqtt_client.publish(STATUS_TOPIC, 'online', retain=True)
        print('Connected to HiveMQ')
        mqtt_connected = True
        return True
    except Exception as e:
        print('MQTT connect failed:', e)
        mqtt_drop()
        return False


def mqtt_keepalive():
    """Called while idle so the broker doesn't drop a quiet connection."""
    if mqtt_client is None:
        mqtt_connect()
        return
    try:
        mqtt_client.ping()
    except Exception as e:
        print('MQTT ping failed:', e)
        mqtt_drop()


def mqtt_poll():
    """Non-blocking check for incoming commands. Called often from the idle loop."""
    if mqtt_client is None:
        return
    try:
        mqtt_client.check_msg()
    except Exception as e:
        print('MQTT poll failed:', e)
        mqtt_drop()


def demo_sleep(seconds):
    deadline = time.ticks_add(time.ticks_ms(), int(seconds * 1000))
    while time.ticks_diff(deadline, time.ticks_ms()) > 0:
        mqtt_poll()
        remaining_ms = time.ticks_diff(deadline, time.ticks_ms())
        time.sleep_ms(min(100, max(1, remaining_ms)))


def mqtt_publish(topic, value, retain=False):
    """Publishes one value. On failure reconnects once and retries. Never raises."""
    global mqtt_connected
    if not wlan.isconnected():
        return False
    for _ in range(2):
        try:
            if mqtt_client is None and not mqtt_connect():
                return False
            mqtt_client.publish(topic, str(value), retain=retain)
            mqtt_connected = True
            return True
        except Exception as e:
            print('Publish failed:', e)
            mqtt_drop()
    return False


def set_manual_actuator_state(actuator, state):
    present = PUMP_PRESENT if actuator == 'pump' else HEATER_PRESENT
    if not present:
        print('Ignoring manual {} command: relay is not installed'.format(actuator))
        return

    if actuator == 'pump':
        topic = PUMP_TOPIC
        relay_on = pump_on
        relay_off = pump_off
        max_on_seconds = MAX_PUMP_RUN_S
    else:
        topic = HEATER_TOPIC
        relay_on = heater_on
        relay_off = heater_off
        max_on_seconds = MAX_HEATER_ON_S

    if state == 'ON':
        if manual_actuator_deadlines[actuator] is None:
            manual_actuator_deadlines[actuator] = time.ticks_add(
                time.ticks_ms(), max_on_seconds * 1000,
            )
        relay_on()
    else:
        relay_off()
        manual_actuator_deadlines[actuator] = None

    if not mqtt_publish(topic, state):
        print('Failed to publish {} state'.format(actuator))


def process_manual_actuator_commands():
    for actuator in ('pump', 'heater'):
        state = manual_actuator_commands[actuator]
        manual_actuator_commands[actuator] = None
        if state is not None:
            set_manual_actuator_state(actuator, state)

    now = time.ticks_ms()
    for actuator in ('pump', 'heater'):
        deadline = manual_actuator_deadlines[actuator]
        if deadline is not None and time.ticks_diff(now, deadline) >= 0:
            set_manual_actuator_state(actuator, 'OFF')


def cancel_manual_actuators():
    for actuator in ('pump', 'heater'):
        if manual_actuator_deadlines[actuator] is not None:
            set_manual_actuator_state(actuator, 'OFF')


def publish_batch(items):
    """items = [(topic, value), ...]. Stops at the first failure so an outage
    can't stall the demo - the OLED run carries on offline."""
    for topic, value in items:
        if not mqtt_publish(topic, value):
            print('Publish skipped/failed - continuing offline')
            return False
    return True


def readings_items(moisture, temp, alerts):
    items = [(MOISTURE_TOPIC, moisture)]
    if temp is not None:
        items.append((TEMPERATURE_TOPIC, round(temp, 1)))
    items.append((ALERTS_TOPIC, ', '.join(alerts) if alerts else 'OK'))
    return items


# ---------- The demo run ----------
def no_actuator_lines(low_moisture, low_temp):
    """Messages for alerts that can't be corrected because the hardware is switched off."""
    lines = []
    if low_moisture and not PUMP_PRESENT:
        lines.append('No pump fitted')
    if low_temp and not HEATER_PRESENT:
        lines.append('No heater fitted')
    return lines


def run_demo():
    global wifi_connected
    wifi_connected = wlan.isconnected()

    show_logo()
    show_status_screen(['Reading sensors...'])

    raw, moisture, temp = take_reading()
    alerts = build_alerts(moisture, temp)
    print('before: raw={} moisture={}% temp={} alerts={}'.format(raw, moisture, temp, alerts))

    low_moisture = 'LOW MOISTURE' in alerts
    low_temp = 'LOW TEMP' in alerts
    want_water = low_moisture and PUMP_PRESENT
    want_heat = low_temp and HEATER_PRESENT

    # Nothing to correct (healthy, alert-only, or the hardware is switched off)
    if not (want_water or want_heat):
        if alerts:
            lines = no_actuator_lines(low_moisture, low_temp) or ['Alert only']
        else:
            lines = ['No action needed']
        update_display(moisture, temp, alerts, lines)
        publish_batch(readings_items(moisture, temp, alerts))
        demo_sleep(RESULT_HOLD_S)
        return

    update_display(moisture, temp, alerts, ['Correcting...'])
    publish_batch(readings_items(moisture, temp, alerts))

    max_cycles = max(1, MAX_CORRECTION_CYCLES)
    cur_moisture, cur_temp, cur_alerts = moisture, temp, alerts
    cycles = 0
    pump_total = 0
    water_tried = False
    heat_tried = False
    heater_active = False
    heater_started = 0
    limit_hit = False
    heater_limit_hit = False

    try:
        while (want_water or want_heat) and cycles < max_cycles:
            cycles += 1

            if want_heat and not heater_active:
                heater_on()
                heater_active = True
                heater_started = time.ticks_ms()
                heat_tried = True
                publish_batch([(HEATER_TOPIC, 'ON')])

            acted = heater_active  # the heater stays on across cycles while temp is low

            if want_water:
                dose = min(PUMP_DOSE_S, MAX_PUMP_RUN_S)
                if pump_total + dose > MAX_TOTAL_PUMP_S:
                    limit_hit = True
                else:
                    lines = ['Pump: ON {}/{}'.format(cycles, max_cycles)]
                    if heater_active:
                        lines.append('Heater: ON')
                    update_display(cur_moisture, cur_temp, cur_alerts, lines)
                    publish_batch([(PUMP_TOPIC, 'ON')])
                    run_pump(dose)
                    pump_total += dose
                    water_tried = True
                    acted = True
                    publish_batch([(PUMP_TOPIC, 'OFF')])

            if not acted:
                break  # pump cap reached and no heater running

            if heater_active:
                state_line = 'Heater: ON'
            else:
                state_line = 'Pump: done {}/{}'.format(cycles, max_cycles)
            for remaining in range(SETTLE_S, 0, -1):
                # safety: a real heater must never stay on past its cap
                if heater_active and time.ticks_diff(time.ticks_ms(), heater_started) > MAX_HEATER_ON_S * 1000:
                    heater_off()
                    heater_active = False
                    heater_limit_hit = True
                    publish_batch([(HEATER_TOPIC, 'OFF')])
                    state_line = 'Heater: cap hit'
                update_display(cur_moisture, cur_temp, cur_alerts,
                               [state_line, 'Re-check in {}s'.format(remaining)])
                demo_sleep(1)

            raw, cur_moisture, cur_temp = take_reading()
            cur_alerts = build_alerts(cur_moisture, cur_temp)
            print('cycle {}: raw={} moisture={}% temp={} alerts={}'.format(
                cycles, raw, cur_moisture, cur_temp, cur_alerts))
            publish_batch(readings_items(cur_moisture, cur_temp, cur_alerts))

            want_water = PUMP_PRESENT and ('LOW MOISTURE' in cur_alerts) and not limit_hit
            want_heat = HEATER_PRESENT and ('LOW TEMP' in cur_alerts) and not heater_limit_hit

            if heater_active and not want_heat:
                heater_off()
                heater_active = False
                publish_batch([(HEATER_TOPIC, 'OFF')])
    finally:
        pump_off()
        heater_off()

    if heater_active:  # loop ended (max cycles) with the heater still on
        publish_batch([(HEATER_TOPIC, 'OFF')])

    still_out = (PUMP_PRESENT and 'LOW MOISTURE' in cur_alerts) or \
                (HEATER_PRESENT and 'LOW TEMP' in cur_alerts)

    deltas = []
    if water_tried:
        deltas.append('Moist {:.0f}>{:.0f}%'.format(moisture, cur_moisture))
    if heat_tried and temp is not None and cur_temp is not None:
        deltas.append('Temp {:.1f}>{:.1f}C'.format(temp, cur_temp))

    if still_out:
        if limit_hit:
            why = 'Pump limit hit'
        elif heater_limit_hit:
            why = 'Heater limit hit'
        else:
            why = 'Stopped: {} tries'.format(cycles)
        lines = [why] + deltas[:1]
    else:
        lines = deltas or ['Done']

    update_display(cur_moisture, cur_temp, cur_alerts, lines)
    demo_sleep(RESULT_HOLD_S)


# ---------- Idle loop ----------
def button_pressed():
    if button.value() == 1:
        time.sleep_ms(30)  # debounce
        return button.value() == 1
    return False


def idle_loop():
    global wifi_connected, remote_run_requested, demo_running
    last_run_start = None
    last_wifi_try = time.ticks_ms()
    last_mqtt_task = time.ticks_ms()

    draw_attract()
    drawn = (wifi_connected, mqtt_connected)

    while True:
        wifi_connected = wlan.isconnected()
        now = time.ticks_ms()

        if wifi_connected:
            mqtt_poll()   # may set remote_run_requested via on_message()
        process_manual_actuator_commands()

        source = None
        if button_pressed():
            source = 'button'
        elif remote_run_requested:
            remote_run_requested = False
            source = 'dashboard'

        if source:
            if last_run_start is not None and time.ticks_diff(now, last_run_start) < MIN_RUN_INTERVAL_MS:
                left = (MIN_RUN_INTERVAL_MS - time.ticks_diff(now, last_run_start)) // 1000 + 1
                mqtt_publish(STATUS_TOPIC, 'cooldown:{}'.format(left))
                show_status_screen(['Cooling down...', '{}s left'.format(left)], duration_s=1.5)
            else:
                last_run_start = now
                cancel_manual_actuators()
                demo_running = True
                mqtt_publish(STATUS_TOPIC, 'running:' + source)
                try:
                    run_demo()
                    mqtt_publish(STATUS_TOPIC, 'done')
                except Exception as e:
                    print('Demo error:', e)
                    mqtt_publish(STATUS_TOPIC, 'error')
                    show_status_screen(['Demo error', str(e)[:16]], duration_s=3)
                finally:
                    pump_off()
                    heater_off()
                    demo_running = False

            if source == 'button':
                while button.value() == 1:  # wait for release so one press = one run
                    time.sleep_ms(10)
            remote_run_requested = False    # ignore clicks that piled up during the run
            wifi_connected = wlan.isconnected()
            draw_attract()
            drawn = (wifi_connected, mqtt_connected)
            last_mqtt_task = time.ticks_ms()
            continue

        if not wifi_connected:
            if time.ticks_diff(now, last_wifi_try) > WIFI_RETRY_EVERY_S * 1000:
                wifi_kick()
                last_wifi_try = now
        elif time.ticks_diff(now, last_mqtt_task) > MQTT_TASK_EVERY_S * 1000:
            mqtt_keepalive()
            last_mqtt_task = now

        if (wifi_connected, mqtt_connected) != drawn:
            draw_attract()
            drawn = (wifi_connected, mqtt_connected)

        time.sleep_ms(20)


# ---------- Boot ----------
def main():
    show_status_screen(['Connecting WiFi...'])
    wifi_ok = wifi_connect_boot()

    mqtt_ok = False
    if wifi_ok:
        show_status_screen(['WiFi: Connected', 'Connecting MQTT...'])
        mqtt_ok = mqtt_connect()
    else:
        show_status_screen(['WiFi: FAILED'], duration_s=2)

    show_status_screen([
        'WiFi: ' + ('OK' if wifi_ok else 'FAILED'),
        'MQTT: ' + ('OK' if mqtt_ok else 'FAILED'),
    ] + ([] if (wifi_ok and mqtt_ok) else ['Continuing offline -', 'local display only']),
        duration_s=3)

    idle_loop()


main()