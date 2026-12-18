#!/usr/bin/env node
/**
 * 采集时段判断：
 * - 中国法定工作日的工作时间（09:00–18:00，北京时间）每 30 分钟更新；
 * - 其余时间（含节假日）每 2 小时更新一次；
 * - 节假日与调休数据来自 holiday-cn，获取失败时退回按周一至周五判断。
 */

import fs from 'node:fs';

const BASE_CRON = '12 */2 * * *';
const WORK_START_HOUR = 9;
const WORK_END_HOUR = 18;
const HOLIDAY_URL = 'https://raw.githubusercontent.com/NateScarlet/holiday-cn/master';

const pad = (value) => String(value).padStart(2, '0');

function beijingNow() {
  return new Date(Date.now() + 8 * 3_600_000);
}

async function isLegalHoliday(dateStr, year) {
  try {
    const response = await fetch(`${HOLIDAY_URL}/${year}.json`, {
      signal: AbortSignal.timeout(10_000),
      headers: { 'user-agent': 'ChenhunNewsBot/1.0 (+holiday-cn)' },
    });
    if (!response.ok) return null;
    const data = await response.json();
    const entry = (data.days || []).find((day) => day.date === dateStr);
    if (!entry) return null;
    return Boolean(entry.isOffDay);
  } catch {
    return null;
  }
}

async function main() {
  const now = beijingNow();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const day = now.getUTCDate();
  const weekday = now.getUTCDay();
  const hour = now.getUTCHours();
  const minute = now.getUTCMinutes();
  const dateStr = `${year}-${pad(month)}-${pad(day)}`;

  const holidayFlag = await isLegalHoliday(dateStr, year);
  const isWorkingDay = holidayFlag === null ? weekday >= 1 && weekday <= 5 : !holidayFlag;
  const isWorkingTime = isWorkingDay && hour >= WORK_START_HOUR && hour < WORK_END_HOUR;

  const eventName = process.env.GITHUB_EVENT_NAME || '';
  const triggerSchedule = (process.env.TRIGGER_SCHEDULE || '').trim();

  let shouldRun = true;
  let reason;
  if (eventName === 'schedule') {
    if (triggerSchedule === BASE_CRON) {
      shouldRun = true;
      reason = '2 小时基础时段';
    } else {
      shouldRun = isWorkingTime;
      reason = isWorkingTime ? '工作日工作时间（30 分钟档）' : '非工作时间，跳过';
    }
  } else {
    reason = eventName ? `${eventName} 触发，直接执行` : '本地/手动执行';
  }

  console.log(
    `[gate] ${dateStr} ${pad(hour)}:${pad(minute)} · 工作日=${isWorkingDay} · 工作时间=${isWorkingTime} · ${reason} · run=${shouldRun}`,
  );
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${shouldRun}\n`);
  } else {
    console.log(String(shouldRun));
  }
}

main().catch((error) => {
  console.error('[gate] 判断失败，默认执行', error);
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'run=true\n');
  }
});
