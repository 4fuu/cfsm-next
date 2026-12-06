// Fixture fleet for tests and local rendering. Shape is the live `/api/servers`
// response of the current deployment (5 servers), mapped to `LiveServer`.
// Regenerate: node scripts/fixtures-from-live.mjs <base-url>
import type { HistoryResponse, LiveServer, ServerStats, SiteConfig, SysConfig } from '../src/shared/types.ts';

export const FIXTURE_SERVERS: LiveServer[] = [
  {
    "id": "6c7b5747-4912-42dd-9a78-f88e623ff00e",
    "name": "us-la-2",
    "server_group": "美国",
    "region": "US",
    "tags": "",
    "price": "",
    "billing_cycle": "month",
    "auto_renewal": "0",
    "currency": "¥",
    "expire_date": "2027-01-04",
    "traffic_limit": "",
    "traffic_calc_type": "total",
    "traffic_alert_percent": null,
    "traffic_alert_state": null,
    "interface": "",
    "reset_day": 1,
    "collect_interval": 0,
    "report_interval": 60,
    "wss_report_interval": 2,
    "connection_mode": "auto",
    "ping_mode": "tcp",
    "custom_ct": "",
    "custom_cu": "",
    "custom_cm": "",
    "custom_bd": "",
    "node_1": "",
    "node_2": "",
    "node_3": "",
    "node_4": "",
    "rx_correction": null,
    "tx_correction": null,
    "offline_notify_disabled": "0",
    "is_hidden": "0",
    "sort_order": 0,
    "history_partition_id": 1,
    "timestamp": 1796477981026,
    "ip_v4": "1",
    "ip_v6": "0",
    "cpu": 2.461333333333333,
    "load_avg": "0.24 0.14 0.10",
    "net_in_speed": 8213212,
    "net_out_speed": 6504641,
    "net_rx": 20636264761,
    "net_tx": 21239168838,
    "net_rx_monthly": 496273857,
    "net_tx_monthly": 490128147,
    "processes": 115,
    "tcp_conn": 76,
    "udp_conn": 8,
    "ram_total": 956,
    "ram_used": 274.8,
    "swap_total": 2047,
    "swap_used": 63,
    "disk_total": 15228,
    "disk_used": 5905,
    "disk": {
      "read_bps": 68,
      "write_bps": 17292,
      "read_iops": 0.02,
      "write_iops": 3.23,
      "await_ms": 0.8,
      "util": 0.02
    },
    "cpu_cores": 1,
    "cpu_info": "AMD EPYC 7K62 48-Core Processor",
    "gpu_info": "",
    "arch": "amd64",
    "os": "Ubuntu 26.04.1 LTS",
    "kernel_version": "7.0.0-44-generic",
    "agent_version": "v1.1.4",
    "boot_time": "1796361227410",
    "last_updated": 1796567493530,
    "ping_ct": 154,
    "ping_cu": 175,
    "ping_cm": 187,
    "ping_bd": false,
    "ping_node_1": false,
    "ping_node_2": false,
    "ping_node_3": false,
    "ping_node_4": false,
    "loss_ct": 0,
    "loss_cu": 0,
    "loss_cm": 0,
    "loss_bd": false,
    "loss_node_1": false,
    "loss_node_2": false,
    "loss_node_3": false,
    "loss_node_4": false,
    "loss": [],
    "ping": [
      {
        "ts": 1796560305247,
        "ct": 153,
        "cu": 162,
        "cm": 183
      },
      {
        "ts": 1796560665285,
        "ct": 151,
        "cu": 159,
        "cm": 1192
      },
      {
        "ts": 1796561025323,
        "ct": 151,
        "cu": 163,
        "cm": 184
      },
      {
        "ts": 1796561385361,
        "ct": 150,
        "cu": 161,
        "cm": 185
      },
      {
        "ts": 1796561745399,
        "ct": 151,
        "cu": 178,
        "cm": 191
      },
      {
        "ts": 1796562105437,
        "ct": 151,
        "cu": 175,
        "cm": 188
      },
      {
        "ts": 1796562465475,
        "ct": 153,
        "cu": 177,
        "cm": 187
      },
      {
        "ts": 1796562825513,
        "ct": 153,
        "cu": 178,
        "cm": 191
      },
      {
        "ts": 1796563185551,
        "ct": 153,
        "cu": 173,
        "cm": 196
      },
      {
        "ts": 1796563545589,
        "ct": 151,
        "cu": 175,
        "cm": 713
      },
      {
        "ts": 1796563905627,
        "ct": 154,
        "cu": 172,
        "cm": 183
      },
      {
        "ts": 1796564265665,
        "ct": 153,
        "cu": 162,
        "cm": 193
      },
      {
        "ts": 1796564625703,
        "ct": 153,
        "cu": 171,
        "cm": 192
      },
      {
        "ts": 1796564985741,
        "ct": 153,
        "cu": 165,
        "cm": 195
      },
      {
        "ts": 1796565345779,
        "ct": 150,
        "cu": 162,
        "cm": 188
      },
      {
        "ts": 1796565705817,
        "ct": 152,
        "cu": 173,
        "cm": 192
      },
      {
        "ts": 1796566065855,
        "ct": 150,
        "cu": 172,
        "cm": 195
      },
      {
        "ts": 1796566425893,
        "ct": 153,
        "cu": 177,
        "cm": 194
      },
      {
        "ts": 1796566785931,
        "ct": 151,
        "cu": 175,
        "cm": 190
      },
      {
        "ts": 1796567145969,
        "ct": 154,
        "cu": 175,
        "cm": 187
      }
    ],
    "last_seen_ts": 1796567493530,
    "is_online": true
  },
  {
    "id": "4afe2304-2e2e-4fd2-8f78-15d4312355a5",
    "name": "us-la-1",
    "server_group": "美国",
    "region": "US",
    "tags": "",
    "price": "",
    "billing_cycle": "month",
    "auto_renewal": "0",
    "currency": "¥",
    "expire_date": "2027-01-09",
    "traffic_limit": "",
    "traffic_calc_type": "total",
    "traffic_alert_percent": null,
    "traffic_alert_state": null,
    "interface": "",
    "reset_day": 1,
    "collect_interval": 0,
    "report_interval": 60,
    "wss_report_interval": 2,
    "connection_mode": "auto",
    "ping_mode": "tcp",
    "custom_ct": "",
    "custom_cu": "",
    "custom_cm": "",
    "custom_bd": "",
    "node_1": "",
    "node_2": "",
    "node_3": "",
    "node_4": "",
    "rx_correction": null,
    "tx_correction": null,
    "offline_notify_disabled": "0",
    "is_hidden": "0",
    "sort_order": 1,
    "history_partition_id": 2,
    "timestamp": 1796477981229,
    "ip_v4": "1",
    "ip_v6": "0",
    "cpu": 0.9016666666666667,
    "load_avg": "0.00 0.00 0.00",
    "net_in_speed": 17478,
    "net_out_speed": 3616,
    "net_rx": 239898738239,
    "net_tx": 240520242114,
    "net_rx_monthly": 67337134,
    "net_tx_monthly": 30281375,
    "processes": 108,
    "tcp_conn": 2,
    "udp_conn": 3,
    "ram_total": 957,
    "ram_used": 464,
    "swap_total": 2047,
    "swap_used": 71,
    "disk_total": 19942,
    "disk_used": 7453,
    "disk": {
      "read_bps": 0,
      "write_bps": 17187,
      "read_iops": 0,
      "write_iops": 4.08,
      "await_ms": 0.39,
      "util": 0.06
    },
    "cpu_cores": 1,
    "cpu_info": "AMD EPYC 7532 32-Core Processor",
    "gpu_info": "",
    "arch": "amd64",
    "os": "Ubuntu 22.04.5 LTS",
    "kernel_version": "5.15.0-204-generic",
    "agent_version": "v1.1.4",
    "boot_time": "1795415264425",
    "last_updated": 1796567492883,
    "ping_ct": 151,
    "ping_cu": 170,
    "ping_cm": 191,
    "ping_bd": false,
    "ping_node_1": false,
    "ping_node_2": false,
    "ping_node_3": false,
    "ping_node_4": false,
    "loss_ct": 0,
    "loss_cu": 0,
    "loss_cm": 0,
    "loss_bd": false,
    "loss_node_1": false,
    "loss_node_2": false,
    "loss_node_3": false,
    "loss_node_4": false,
    "loss": [],
    "ping": [
      {
        "ts": 1796560305247,
        "ct": 151,
        "cu": 161,
        "cm": 191
      },
      {
        "ts": 1796560665285,
        "ct": 152,
        "cu": 161,
        "cm": 191
      },
      {
        "ts": 1796561025323,
        "ct": 153,
        "cu": 160,
        "cm": 191
      },
      {
        "ts": 1796561385361,
        "ct": 153,
        "cu": 164,
        "cm": 189
      },
      {
        "ts": 1796561745399,
        "ct": 152,
        "cu": 175,
        "cm": 185
      },
      {
        "ts": 1796562105437,
        "ct": 155,
        "cu": 174,
        "cm": 187
      },
      {
        "ts": 1796562465475,
        "ct": 151,
        "cu": 173,
        "cm": 183
      },
      {
        "ts": 1796562825513,
        "ct": 153,
        "cu": 179,
        "cm": 191
      },
      {
        "ts": 1796563185551,
        "ct": 150,
        "cu": 174,
        "cm": 190
      },
      {
        "ts": 1796563545589,
        "ct": 151,
        "cu": 176,
        "cm": 191
      },
      {
        "ts": 1796563905627,
        "ct": 151,
        "cu": 174,
        "cm": 193
      },
      {
        "ts": 1796564265665,
        "ct": 151,
        "cu": 160,
        "cm": 193
      },
      {
        "ts": 1796564625703,
        "ct": 153,
        "cu": 170,
        "cm": 195
      },
      {
        "ts": 1796564985741,
        "ct": 155,
        "cu": 175,
        "cm": 194
      },
      {
        "ts": 1796565345779,
        "ct": 152,
        "cu": 167,
        "cm": 192
      },
      {
        "ts": 1796565705817,
        "ct": 150,
        "cu": 174,
        "cm": 195
      },
      {
        "ts": 1796566065855,
        "ct": 154,
        "cu": 173,
        "cm": 188
      },
      {
        "ts": 1796566425893,
        "ct": 153,
        "cu": 178,
        "cm": 190
      },
      {
        "ts": 1796566785931,
        "ct": 151,
        "cu": 174,
        "cm": 188
      },
      {
        "ts": 1796567145969,
        "ct": 151,
        "cu": 170,
        "cm": 191
      }
    ],
    "last_seen_ts": 1796567492883,
    "is_online": true
  },
  {
    "id": "10cfc232-2922-449f-a313-b8956e1247eb",
    "name": "hk1",
    "server_group": "香港",
    "region": "HK",
    "tags": "",
    "price": "",
    "billing_cycle": "month",
    "auto_renewal": "0",
    "currency": "¥",
    "expire_date": "2027-07-24",
    "traffic_limit": "",
    "traffic_calc_type": "total",
    "traffic_alert_percent": null,
    "traffic_alert_state": null,
    "interface": "",
    "reset_day": 1,
    "collect_interval": 0,
    "report_interval": 60,
    "wss_report_interval": 2,
    "connection_mode": "auto",
    "ping_mode": "tcp",
    "custom_ct": "",
    "custom_cu": "",
    "custom_cm": "",
    "custom_bd": "",
    "node_1": "",
    "node_2": "",
    "node_3": "",
    "node_4": "",
    "rx_correction": null,
    "tx_correction": null,
    "offline_notify_disabled": "0",
    "is_hidden": "0",
    "sort_order": 2,
    "history_partition_id": 3,
    "timestamp": 1796477984013,
    "ip_v4": "1",
    "ip_v6": "0",
    "cpu": 0.8866666666666667,
    "load_avg": "0.00 0.00 0.00",
    "net_in_speed": 11398,
    "net_out_speed": 3560,
    "net_rx": 9154519401,
    "net_tx": 9800778389,
    "net_rx_monthly": 2678753766,
    "net_tx_monthly": 2777024489,
    "processes": 109,
    "tcp_conn": 1,
    "udp_conn": 4,
    "ram_total": 913,
    "ram_used": 412.3333333333333,
    "swap_total": 767,
    "swap_used": 21,
    "disk_total": 9837,
    "disk_used": 3441,
    "disk": {
      "read_bps": 0,
      "write_bps": 14799,
      "read_iops": 0,
      "write_iops": 1.71,
      "await_ms": 0.4,
      "util": 0
    },
    "cpu_cores": 1,
    "cpu_info": "AMD EPYC 7K62 48-Core Processor",
    "gpu_info": "",
    "arch": "amd64",
    "os": "Ubuntu 24.04.4 LTS",
    "kernel_version": "6.8.0-151-generic",
    "agent_version": "v1.1.4",
    "boot_time": "1796291118070",
    "last_updated": 1796567492650,
    "ping_ct": 9,
    "ping_cu": 6,
    "ping_cm": 28,
    "ping_bd": false,
    "ping_node_1": false,
    "ping_node_2": false,
    "ping_node_3": false,
    "ping_node_4": false,
    "loss_ct": 0,
    "loss_cu": 0,
    "loss_cm": 0,
    "loss_bd": false,
    "loss_node_1": false,
    "loss_node_2": false,
    "loss_node_3": false,
    "loss_node_4": false,
    "loss": [],
    "ping": [
      {
        "ts": 1796560305247,
        "ct": 9,
        "cu": 7,
        "cm": 27
      },
      {
        "ts": 1796560665285,
        "ct": 9,
        "cu": 7,
        "cm": 46
      },
      {
        "ts": 1796561025323,
        "ct": 9,
        "cu": 7,
        "cm": 16
      },
      {
        "ts": 1796561385361,
        "ct": 8,
        "cu": 7,
        "cm": 16
      },
      {
        "ts": 1796561745399,
        "ct": 10,
        "cu": 8,
        "cm": 29
      },
      {
        "ts": 1796562105437,
        "ct": 9,
        "cu": 6,
        "cm": 19
      },
      {
        "ts": 1796562465475,
        "ct": 9,
        "cu": 6,
        "cm": 43
      },
      {
        "ts": 1796562825513,
        "ct": 9,
        "cu": 7,
        "cm": 26
      },
      {
        "ts": 1796563185551,
        "ct": 9,
        "cu": 7,
        "cm": 24
      },
      {
        "ts": 1796563545589,
        "ct": 8,
        "cu": 7,
        "cm": 45
      },
      {
        "ts": 1796563905627,
        "ct": 9,
        "cu": 7,
        "cm": 45
      },
      {
        "ts": 1796564265665,
        "ct": 9,
        "cu": 6,
        "cm": 20
      },
      {
        "ts": 1796564625703,
        "ct": 8,
        "cu": 6,
        "cm": 28
      },
      {
        "ts": 1796564985741,
        "ct": 10,
        "cu": 7,
        "cm": 20
      },
      {
        "ts": 1796565345779,
        "ct": 9,
        "cu": 7,
        "cm": 26
      },
      {
        "ts": 1796565705817,
        "ct": 8,
        "cu": 7,
        "cm": 28
      },
      {
        "ts": 1796566065855,
        "ct": 8,
        "cu": 7,
        "cm": 21
      },
      {
        "ts": 1796566425893,
        "ct": 9,
        "cu": 7,
        "cm": 29
      },
      {
        "ts": 1796566785931,
        "ct": 9,
        "cu": 8,
        "cm": 34
      },
      {
        "ts": 1796567145969,
        "ct": 9,
        "cu": 6,
        "cm": 28
      }
    ],
    "last_seen_ts": 1796567492650,
    "is_online": true
  },
  {
    "id": "f6bd14a3-e78b-4c08-9aef-58ebfb9211ba",
    "name": "aliyun-sh-2",
    "server_group": "上海",
    "region": "CN",
    "tags": "",
    "price": "",
    "billing_cycle": "month",
    "auto_renewal": "0",
    "currency": "¥",
    "expire_date": "2027-01-06",
    "traffic_limit": "",
    "traffic_calc_type": "total",
    "traffic_alert_percent": null,
    "traffic_alert_state": null,
    "interface": "",
    "reset_day": 1,
    "collect_interval": 0,
    "report_interval": 60,
    "wss_report_interval": 2,
    "connection_mode": "auto",
    "ping_mode": "tcp",
    "custom_ct": "",
    "custom_cu": "",
    "custom_cm": "www.migu.cn",
    "custom_bd": "",
    "node_1": "",
    "node_2": "",
    "node_3": "",
    "node_4": "",
    "rx_correction": null,
    "tx_correction": null,
    "offline_notify_disabled": "0",
    "is_hidden": "0",
    "sort_order": 3,
    "history_partition_id": 4,
    "timestamp": 1796478436066,
    "ip_v4": "1",
    "ip_v6": "0",
    "cpu": 3.6680000000000006,
    "load_avg": "0.35 0.28 0.26",
    "net_in_speed": 1357341,
    "net_out_speed": 1035534,
    "net_rx": 32035996820,
    "net_tx": 30550016283,
    "net_rx_monthly": 25685184661,
    "net_tx_monthly": 25868712539,
    "processes": 128,
    "tcp_conn": 31,
    "udp_conn": 10,
    "ram_total": 1735,
    "ram_used": 704.5666666666667,
    "swap_total": 4095,
    "swap_used": 245,
    "disk_total": 19982,
    "disk_used": 7611,
    "disk": {
      "read_bps": 136,
      "write_bps": 63217,
      "read_iops": 0.03,
      "write_iops": 4.54,
      "await_ms": 0.78,
      "util": 0.06
    },
    "cpu_cores": 2,
    "cpu_info": "Intel(R) Xeon(R) Platinum",
    "gpu_info": "",
    "arch": "amd64",
    "os": "Ubuntu 26.04.1 LTS",
    "kernel_version": "7.0.0-44-generic",
    "agent_version": "v1.1.4",
    "boot_time": "1796467052540",
    "last_updated": 1796567492929,
    "ping_ct": 26,
    "ping_cu": 30,
    "ping_cm": 4,
    "ping_bd": false,
    "ping_node_1": false,
    "ping_node_2": false,
    "ping_node_3": false,
    "ping_node_4": false,
    "loss_ct": 0,
    "loss_cu": 0,
    "loss_cm": 0,
    "loss_bd": false,
    "loss_node_1": false,
    "loss_node_2": false,
    "loss_node_3": false,
    "loss_node_4": false,
    "loss": [],
    "ping": [
      {
        "ts": 1796560305247,
        "ct": 26,
        "cu": 31,
        "cm": 4
      },
      {
        "ts": 1796560665285,
        "ct": 28,
        "cu": 30,
        "cm": 4
      },
      {
        "ts": 1796561025323,
        "ct": 27,
        "cu": 29,
        "cm": 4
      },
      {
        "ts": 1796561385361,
        "ct": 26,
        "cu": 30,
        "cm": 3
      },
      {
        "ts": 1796561745399,
        "ct": 26,
        "cu": 30,
        "cm": 3
      },
      {
        "ts": 1796562105437,
        "ct": 27,
        "cu": 30,
        "cm": 3
      },
      {
        "ts": 1796562465475,
        "ct": 27,
        "cu": 30,
        "cm": 4
      },
      {
        "ts": 1796562825513,
        "ct": 27,
        "cu": 30,
        "cm": 3
      },
      {
        "ts": 1796563185551,
        "ct": 26,
        "cu": 29,
        "cm": 4
      },
      {
        "ts": 1796563545589,
        "ct": 26,
        "cu": 30,
        "cm": 4
      },
      {
        "ts": 1796563905627,
        "ct": 25,
        "cu": 29,
        "cm": 3
      },
      {
        "ts": 1796564265665,
        "ct": 27,
        "cu": 30,
        "cm": 3
      },
      {
        "ts": 1796564625703,
        "ct": 27,
        "cu": 30,
        "cm": 3
      },
      {
        "ts": 1796564985741,
        "ct": 26,
        "cu": 29,
        "cm": 3
      },
      {
        "ts": 1796565345779,
        "ct": 27,
        "cu": 29,
        "cm": 3
      },
      {
        "ts": 1796565705817,
        "ct": 26,
        "cu": 30,
        "cm": 4
      },
      {
        "ts": 1796566065855,
        "ct": 27,
        "cu": 30,
        "cm": 4
      },
      {
        "ts": 1796566425893,
        "ct": 27,
        "cu": 29,
        "cm": 4
      },
      {
        "ts": 1796566785931,
        "ct": 26,
        "cu": 29,
        "cm": 3
      },
      {
        "ts": 1796567145969,
        "ct": 26,
        "cu": 30,
        "cm": 4
      }
    ],
    "last_seen_ts": 1796567492929,
    "is_online": true
  },
  {
    "id": "dc2b7310-fac2-48ea-bdb2-ac6d9c4f9513",
    "name": "aliyun-sh-1",
    "server_group": "上海",
    "region": "CN",
    "tags": "",
    "price": "",
    "billing_cycle": "month",
    "auto_renewal": "0",
    "currency": "¥",
    "expire_date": "2027-09-01",
    "traffic_limit": "",
    "traffic_calc_type": "total",
    "traffic_alert_percent": null,
    "traffic_alert_state": null,
    "interface": "",
    "reset_day": 1,
    "collect_interval": 0,
    "report_interval": 60,
    "wss_report_interval": 2,
    "connection_mode": "auto",
    "ping_mode": "tcp",
    "custom_ct": "",
    "custom_cu": "",
    "custom_cm": "",
    "custom_bd": "",
    "node_1": "",
    "node_2": "",
    "node_3": "",
    "node_4": "",
    "rx_correction": null,
    "tx_correction": null,
    "offline_notify_disabled": "0",
    "is_hidden": "0",
    "sort_order": 4,
    "history_partition_id": 5,
    "timestamp": 1796478522746,
    "ip_v4": "1",
    "ip_v6": "0",
    "cpu": 3.1810000000000005,
    "load_avg": "0.00 0.04 0.08",
    "net_in_speed": 114613,
    "net_out_speed": 76763,
    "net_rx": 76694502172,
    "net_tx": 62940523722,
    "net_rx_monthly": 2144631891,
    "net_tx_monthly": 1233833719,
    "processes": 125,
    "tcp_conn": 17,
    "udp_conn": 9,
    "ram_total": 1612,
    "ram_used": 520.9333333333333,
    "swap_total": 2047,
    "swap_used": 24,
    "disk_total": 40138,
    "disk_used": 8835,
    "disk": {
      "read_bps": 0,
      "write_bps": 214157,
      "read_iops": 0,
      "write_iops": 17.76,
      "await_ms": 0.55,
      "util": 0.18
    },
    "cpu_cores": 2,
    "cpu_info": "Intel(R) Xeon(R) Platinum",
    "gpu_info": "",
    "arch": "amd64",
    "os": "Ubuntu 24.04.2 LTS",
    "kernel_version": "6.8.0-151-generic",
    "agent_version": "v1.1.4",
    "boot_time": "1795854962603",
    "last_updated": 1796567434065,
    "ping_ct": 31,
    "ping_cu": 35,
    "ping_cm": 46,
    "ping_bd": false,
    "ping_node_1": false,
    "ping_node_2": false,
    "ping_node_3": false,
    "ping_node_4": false,
    "loss_ct": 0,
    "loss_cu": 0,
    "loss_cm": 0,
    "loss_bd": false,
    "loss_node_1": false,
    "loss_node_2": false,
    "loss_node_3": false,
    "loss_node_4": false,
    "loss": [],
    "ping": [
      {
        "ts": 1796560305247,
        "ct": 31,
        "cu": 34,
        "cm": 39
      },
      {
        "ts": 1796560665285,
        "ct": 30,
        "cu": 34,
        "cm": 35
      },
      {
        "ts": 1796561025323,
        "ct": 32,
        "cu": 34,
        "cm": 47
      },
      {
        "ts": 1796561385361,
        "ct": 31,
        "cu": 34,
        "cm": 39
      },
      {
        "ts": 1796561745399,
        "ct": 32,
        "cu": 34,
        "cm": 39
      },
      {
        "ts": 1796562105437,
        "ct": 31,
        "cu": 34,
        "cm": 47
      },
      {
        "ts": 1796562465475,
        "ct": 31,
        "cu": 34,
        "cm": 47
      },
      {
        "ts": 1796562825513,
        "ct": 31,
        "cu": 34,
        "cm": 46
      },
      {
        "ts": 1796563185551,
        "ct": 32,
        "cu": 34,
        "cm": 42
      },
      {
        "ts": 1796563545589,
        "ct": 30,
        "cu": 34,
        "cm": 43
      },
      {
        "ts": 1796563905627,
        "ct": 31,
        "cu": 33,
        "cm": 44
      },
      {
        "ts": 1796564265665,
        "ct": 31,
        "cu": 34,
        "cm": 39
      },
      {
        "ts": 1796564625703,
        "ct": 31,
        "cu": 34,
        "cm": 40
      },
      {
        "ts": 1796564985741,
        "ct": 29,
        "cu": 34,
        "cm": 48
      },
      {
        "ts": 1796565345779,
        "ct": 30,
        "cu": 34,
        "cm": 37
      },
      {
        "ts": 1796565705817,
        "ct": 30,
        "cu": 34,
        "cm": 43
      },
      {
        "ts": 1796566065855,
        "ct": 30,
        "cu": 33,
        "cm": 49
      },
      {
        "ts": 1796566425893,
        "ct": 31,
        "cu": 35,
        "cm": 45
      },
      {
        "ts": 1796566785931,
        "ct": 31,
        "cu": 34,
        "cm": 42
      },
      {
        "ts": 1796567145969,
        "ct": 31,
        "cu": 35,
        "cm": 46
      }
    ],
    "last_seen_ts": 1796567434065,
    "is_online": true
  }
];

export const FIXTURE_STATS: ServerStats = {
  "total": 5,
  "online": 5,
  "offline": 0,
  "globalSpeedIn": 9714042,
  "globalSpeedOut": 7624114,
  "globalNetTx": 365050729346,
  "globalNetRx": 378420021393
};

export const FIXTURE_REGION_STATS: Record<string, number> = {
  "US": 2,
  "HK": 1,
  "CN": 2
};

export const FIXTURE_SYS_CONFIG: SysConfig = {
  "show_price": true,
  "show_expire": true,
  "show_tf": true,
  "show_three_net_details": true,
  "custom_ct_name": "电信",
  "custom_cu_name": "联通",
  "custom_cm_name": "移动",
  "custom_bd_name": "BGP",
  "node_1_name": "Node 1",
  "node_2_name": "Node 2",
  "node_3_name": "Node 3",
  "node_4_name": "Node 4",
  "display_mode": "bar",
  "latency_window": {
    "points": 20,
    "hours": 2
  }
};

export const FIXTURE_SITE_CONFIG: SiteConfig = {
  version: 'cfsm-next',
  is_public: true,
  authorization: false,
  turnstile_enabled: false,
  turnstile_login_enabled: false,
  turnstile_site_key: '',
  site_title: '4fu Servers',
  default_language: 'zh',
  preferred_theme: 'auto',
  theme_options: {
    show_summary: true, show_globe: true, show_toolbar: true, show_groups: true,
    color_mode: 'auto', show_price: true, show_cost: true, primary_currency: 'CNY',
    show_ping: true, ping_style: 'blocks', ping_layout: 'rows', pond: false, scene: 'pond',
  },
  verified: false,
  turnstile_verified: null,
  frontend_ws_timeout_minutes: 0,
  long_history_points: 120,
  latency_window: { points: 20, hours: 2 },
};

/** The same fleet with one server offline, to exercise the offline state. */
export function withOffline(id: string, offlineForMs = 37 * 60_000): LiveServer[] {
  const seen = Date.now() - offlineForMs;
  return FIXTURE_SERVERS.map((s) => (s.id === id
    ? { ...s, is_online: false, last_seen_ts: seen, last_updated: seen, timestamp: seen, ping: [], loss: [] }
    : s));
}

/** Deterministic pseudo-random series, so chart tests are stable. */
export function fixtureHistory(
  id: string,
  hours: number,
  stepMs: number,
  now = 1_796_566_070_000,
): HistoryResponse {
  let seed = 0;
  for (const ch of id) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  const start = now - hours * 3_600_000;
  const points = [];
  for (let ts = start; ts <= now; ts += stepMs) {
    const wave = Math.sin((ts / 3_600_000) * 2.2);
    points.push({
      ts,
      n: 1,
      cpu: +(12 + 6 * wave + rand() * 3).toFixed(2),
      cpu_max: +(18 + 6 * wave + rand() * 5).toFixed(2),
      load_avg: [(0.4 + 0.2 * wave).toFixed(2), '0.35', '0.30'].join(' '),
      ram_used: Math.round(420 + 60 * wave + rand() * 20),
      ram_used_max: Math.round(460 + 60 * wave + rand() * 30),
      ram_total: 956,
      swap_used: 63,
      swap_total: 2047,
      disk_used: 5905,
      disk_total: 15228,
      net_in_speed: Math.round(20000 + 12000 * wave + rand() * 8000),
      net_in_speed_max: Math.round(40000 + 12000 * wave + rand() * 12000),
      net_out_speed: Math.round(12000 + 6000 * wave + rand() * 5000),
      net_out_speed_max: Math.round(25000 + 6000 * wave + rand() * 9000),
      net_rx: 20569573789 + Math.round(((ts - start) / 1000) * 20000),
      net_tx: 21172667387 + Math.round(((ts - start) / 1000) * 12000),
      processes: Math.round(115 + 8 * wave),
      tcp_conn: Math.round(15 + 5 * wave),
      udp_conn: 6,
      disk_read_bps: Math.round(rand() * 50000),
      disk_write_bps: Math.round(8000 + rand() * 20000),
      disk_read_iops: +(rand() * 4).toFixed(2),
      disk_write_iops: +(1 + rand() * 3).toFixed(2),
      disk_await_ms: +(0.3 + rand() * 0.5).toFixed(2),
      disk_util: +(rand() * 3).toFixed(2),
      ping_ct: Math.round(150 + 8 * wave + rand() * 6),
      ping_ct_max: Math.round(158 + 8 * wave + rand() * 10),
      loss_ct: 0,
      ping_cu: Math.round(170 + 6 * wave + rand() * 6),
      ping_cu_max: Math.round(178 + 6 * wave + rand() * 10),
      loss_cu: 0,
      ping_cm: Math.round(190 + 10 * wave + rand() * 8),
      ping_cm_max: Math.round(200 + 10 * wave + rand() * 12),
      loss_cm: rand() < 0.05 ? 33 : 0,
      ping_bd: null,
      ping_bd_max: null,
      loss_bd: null,
    });
  }
  const resolution = stepMs >= 3_600_000 ? '1h' : stepMs >= 300_000 ? '5m' : stepMs >= 60_000 ? '1m' : 'raw';
  return { id, hours, resolution, step: stepMs, points, gaps: [] };
}
