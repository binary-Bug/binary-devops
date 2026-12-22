const fs = require('fs');

function dateInTimezone(date, timeZone) {
  return date.toLocaleDateString('en-CA', { timeZone });
}

function getDateKey(value) {
  if (typeof value !== 'string' || !value) return null;
  const datePart = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : null;
}

function addDays(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function evaluateFilterRule(item, rule, todayStr) {
  const field = rule.field;
  const operator = rule.operator;
  const value = rule.value;
  const itemVal = item[field] === undefined || item[field] === null ? '' : item[field];

  const textOps = [
    'contains', 'does_not_contain', 'equals', 'not_equals', 'starts_with',
    'is_empty', 'is_not_empty',
  ];
  if (textOps.includes(operator) && field !== 'tags') {
    const strVal = String(itemVal).toLowerCase();
    const strCmp = String(value || '').toLowerCase();
    switch (operator) {
      case 'contains': return strVal.includes(strCmp);
      case 'does_not_contain': return !strVal.includes(strCmp);
      case 'equals': return strVal === strCmp;
      case 'not_equals': return strVal !== strCmp;
      case 'starts_with': return strVal.startsWith(strCmp);
      case 'is_empty': return strVal === '';
      case 'is_not_empty': return strVal !== '';
      default: return false;
    }
  }

  if (['is_any_of', 'is_none_of'].includes(operator)) {
    const values = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? value.split(',').map((entry) => entry.trim()).filter(Boolean)
        : [value];
    const matches = values.includes(String(itemVal));
    return operator === 'is_any_of' ? matches : !matches;
  }

  const numericOperators = ['greater_than', 'less_than', 'gte', 'lte', 'is_between'];
  if (
    numericOperators.includes(operator) ||
    (['equals', 'not_equals'].includes(operator) && typeof itemVal === 'number')
  ) {
    const number = parseFloat(itemVal) || 0;
    switch (operator) {
      case 'equals': return number === (parseFloat(value) || 0);
      case 'not_equals': return number !== (parseFloat(value) || 0);
      case 'greater_than': return number > (parseFloat(value) || 0);
      case 'less_than': return number < (parseFloat(value) || 0);
      case 'gte': return number >= (parseFloat(value) || 0);
      case 'lte': return number <= (parseFloat(value) || 0);
      case 'is_between':
        return Array.isArray(value) && value.length === 2 &&
          number >= parseFloat(value[0]) && number <= parseFloat(value[1]);
      default: return false;
    }
  }

  const dateOperators = [
    'is_before', 'is_after', 'is_overdue', 'is_in_next_n_days',
  ];
  if (
    dateOperators.includes(operator) ||
    (['equals', 'is_between'].includes(operator) &&
      ['nextDue', 'startDate', 'lastPaidDate'].includes(field))
  ) {
    const itemDate = getDateKey(itemVal);
    if (!itemDate) return false;

    switch (operator) {
      case 'equals': return itemDate === getDateKey(value);
      case 'is_before': return itemDate < getDateKey(value);
      case 'is_after': return itemDate > getDateKey(value);
      case 'is_between': {
        if (!Array.isArray(value) || value.length !== 2) return false;
        const start = getDateKey(value[0]);
        const end = getDateKey(value[1]);
        return Boolean(start && end && itemDate >= start && itemDate <= end);
      }
      case 'is_overdue': return itemDate < todayStr;
      case 'is_in_next_n_days': {
        const days = parseInt(value, 10) || 0;
        return itemDate >= todayStr && itemDate <= addDays(todayStr, days);
      }
      default: return false;
    }
  }

  if (field === 'tags') {
    const tags = Array.isArray(itemVal) ? itemVal : [];
    const compareTags = Array.isArray(value)
      ? value
      : typeof value === 'string'
        ? value.split(',').map((entry) => entry.trim()).filter(Boolean)
        : value
          ? [value]
          : [];

    switch (operator) {
      case 'contains_any': return compareTags.some((tag) => tags.includes(tag));
      case 'contains_all':
        return compareTags.length > 0 && compareTags.every((tag) => tags.includes(tag));
      case 'contains_none': return !compareTags.some((tag) => tags.includes(tag));
      case 'is_empty': return tags.length === 0;
      case 'is_not_empty': return tags.length > 0;
      default: return false;
    }
  }

  return false;
}

function getConfiguredFilters(data) {
  const filters = data.filters || {};
  return {
    searchQuery: filters.searchQuery || data.searchQuery || '',
    activeFilters: Array.isArray(filters.activeFilters)
      ? filters.activeFilters
      : Array.isArray(data.activeFilters)
        ? data.activeFilters
        : [],
    advancedFilter: filters.advancedFilter || data.advancedFilter,
  };
}

function getAppliedFiltersSummary(data) {
  const { searchQuery, activeFilters, advancedFilter } = getConfiguredFilters(data);
  const escapeHtml = (value) => String(value)
    .replace(/\s+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const applied = [];

  if (searchQuery.trim()) {
    applied.push(`Search: <code>${escapeHtml(searchQuery.trim())}</code>`);
  }
  if (activeFilters.length > 0) {
    applied.push(`Tags: <code>${escapeHtml(activeFilters.join(', '))}</code>`);
  }
  if (advancedFilter && advancedFilter.enabled &&
      Array.isArray(advancedFilter.rules) && advancedFilter.rules.length > 0) {
    const conjunction = advancedFilter.conjunction === 'OR' ? 'OR' : 'AND';
    const rules = advancedFilter.rules.map((rule) => {
      const field = rule.field || 'field';
      const operator = String(rule.operator || 'matches').replace(/_/g, ' ');
      const value = Array.isArray(rule.value)
        ? rule.value.join(', ')
        : rule.value === undefined || rule.value === null
          ? ''
          : String(rule.value);
      return escapeHtml(`${field} ${operator}${value ? ` ${value}` : ''}`);
    });
    applied.push(`Advanced (${conjunction}): <code>${rules.join('; ')}</code>`);
  }

  return applied.length > 0
    ? `Applied and respected: ${applied.join('; ')}`
    : 'None (all eligible commitments considered)';
}

function filterItems(items, data, todayStr = dateInTimezone(new Date(), 'Asia/Kolkata')) {
  const { searchQuery, activeFilters, advancedFilter } = getConfiguredFilters(data);
  const query = searchQuery.trim().toLowerCase();

  return items.filter((item) => {
    if (
      advancedFilter &&
      advancedFilter.enabled &&
      Array.isArray(advancedFilter.rules) &&
      advancedFilter.rules.length > 0
    ) {
      const matchesRuleSet = advancedFilter.conjunction === 'OR'
        ? advancedFilter.rules.some((rule) => evaluateFilterRule(item, rule, todayStr))
        : advancedFilter.rules.every((rule) => evaluateFilterRule(item, rule, todayStr));
      if (!matchesRuleSet) return false;
    }

    if (
      activeFilters.length > 0 &&
      (!Array.isArray(item.tags) || !item.tags.some((tag) => activeFilters.includes(tag)))
    ) return false;

    if (query) {
      const name = (item.name || '').toLowerCase();
      const category = (item.category || '').toLowerCase();
      if (!name.includes(query) && !category.includes(query)) return false;
    }

    return true;
  });
}

async function fetchFintrackData() {
  const restUrl = process.env.UPSTASH_REDIS_REST_URL;
  const restToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const key = process.env.UPSTASH_REDIS_KEY;
  if (!restUrl || !restToken || !key) {
    throw new Error('Missing required Upstash Redis environment variables.');
  }

  const endpoint = `${restUrl.trim().replace(/\/+$/, '')}/get/${encodeURIComponent(key.trim())}`;
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${restToken.trim()}` },
  });
  if (!response.ok) {
    throw new Error(`Upstash Redis fetch failed with HTTP ${response.status}`);
  }

  const responseData = await response.json();
  if (!responseData || typeof responseData !== 'object' || !('result' in responseData)) {
    throw new Error('Upstash Redis returned an invalid state response.');
  }
  if (responseData.result === null) {
    throw new Error(`No Fintrack data found in Upstash Redis key "${key.trim()}".`);
  }
  if (typeof responseData.result !== 'string') {
    throw new Error('Upstash Redis returned an invalid application state.');
  }

  const data = JSON.parse(responseData.result);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Upstash Redis returned invalid application state.');
  }
  return data;
}

async function run() {
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

  let dispatchStatus = 'Skipped - No dues found';
  let dueToday = [];
  let upcoming = [];
  let overdue = [];
  let dayOfWeek = '';
  let todayStr = '';
  let cloudStorageStatus = 'Not checked';
  let filtersSummary = 'Unavailable (cloud state not loaded)';
  let runTimeStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

  // Helper to write to Github Step Summary
  const writeSummary = () => {
    let md = `## 🔔 Fintrack Pro Reminders Run Report\n\n`;
    md += `**Run Time (IST):** ${runTimeStr}\n`;
    md += `**Cloud Storage:** Upstash Redis\n`;
    md += `**Cloud Storage Status:** ${cloudStorageStatus}\n`;
    md += `**Filters Applied:** ${filtersSummary}\n`;
    md += `**Telegram Dispatch Status:** ${dispatchStatus}\n\n`;

    const totalTriggered = dueToday.length + upcoming.length + (dayOfWeek === 'Monday' ? overdue.length : 0);

    if (totalTriggered === 0) {
      md += `> ✅ **All Clear:** No commitments due today, in the next 2 days, or pending weekly overdue digest.\n`;
    } else {
      if (dueToday.length > 0) {
        md += `### 🚨 Due Today (0 Days)\n`;
        md += `| Name | Amount (₹) | Category |\n|---|---|---|\n`;
        dueToday.forEach(i => {
          md += `| ${i.name} | ₹${i.cost || 0} | ${i.category || 'N/A'} |\n`;
        });
        md += `\n`;
      }
      
      if (upcoming.length > 0) {
        md += `### ⏳ Upcoming (Next 2 Days)\n`;
        md += `| Name | Amount (₹) | Due Date |\n|---|---|---|\n`;
        upcoming.forEach(i => {
          md += `| ${i.name} | ₹${i.cost || 0} | ${i.nextDue} |\n`;
        });
        md += `\n`;
      }

      md += `### ⚠️ Overdue (Weekly Digest)\n`;
      if (dayOfWeek !== 'Monday') {
        md += `*Skipped: Overdue digest only triggers on Mondays.*\n\n`;
      } else if (overdue.length === 0) {
        md += `*No overdue items!*\n\n`;
      } else {
        md += `| Name | Amount (₹) | Due Date | Days Overdue |\n|---|---|---|---|\n`;
        overdue.forEach(i => {
          md += `| ${i.name} | ₹${i.cost || 0} | ${i.nextDue} | ${Math.abs(i._diff)} Days |\n`;
        });
        md += `\n`;
      }
    }

    if (process.env.GITHUB_STEP_SUMMARY) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md, 'utf-8');
      } catch (e) {
        console.error("Failed to write to GITHUB_STEP_SUMMARY:", e);
      }
    } else {
      console.log("\n--- GITHUB STEP SUMMARY ---");
      console.log(md);
      console.log("---------------------------\n");
    }
  };

  try {
    if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
      throw new Error("Missing required Telegram environment variables.");
    }

    console.log("Fetching Fintrack data from Upstash Redis...");
    cloudStorageStatus = 'Connecting';
    const data = await fetchFintrackData();
    cloudStorageStatus = 'Connected';
    filtersSummary = getAppliedFiltersSummary(data);

    const activeItems = data.activeItems || [];
    const oneTimeItems = data.oneTimeItems || [];
    const clearedDues = data.clearedDues || [];

    // Date Logic in IST
    const now = new Date();
    todayStr = dateInTimezone(now, 'Asia/Kolkata');
    const todayDate = new Date(todayStr); // UTC Midnight of the local date
    dayOfWeek = now.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', weekday: 'long' });

    console.log(`Processing for Today (IST): ${todayStr} (${dayOfWeek})`);
    const filteredActiveItems = filterItems(activeItems, data, todayStr);
    const filteredOneTimeItems = filterItems(oneTimeItems, data, todayStr);

    const daysDiff = (dateStr) => {
      const d = new Date(dateStr);
      const diff = d.getTime() - todayDate.getTime();
      return Math.round(diff / (1000 * 60 * 60 * 24));
    };

    let totalItemsProcessed = 0;

    const processItem = (item, isOneTime) => {
      if (!item.nextDue) return;
      if (item.status === 'Paid') return; // Defensive check
      
      // Filter out cleared one-time items
      if (isOneTime) {
        const d = new Date(item.nextDue);
        const key = item.id + "_" + d.getTime();
        if (clearedDues.includes(key)) return;
      }

      const diff = daysDiff(item.nextDue);
      item._diff = diff; // store diff for summary
      totalItemsProcessed++;

      if (diff === 0) {
        dueToday.push(item);
      } else if (diff > 0 && diff <= 2) {
        upcoming.push(item);
      } else if (diff < 0) {
        overdue.push(item);
      }
    };

    filteredActiveItems.forEach(item => processItem(item, false));
    filteredOneTimeItems.forEach(item => processItem(item, true));

    console.log(`Processed ${totalItemsProcessed} uncleared items.`);
    console.log(`Due Today: ${dueToday.length}, Upcoming next 2 days: ${upcoming.length}, Overdue: ${overdue.length}`);

    // Build the Telegram Message Payload
    let messageHtml = "";

    if (dueToday.length > 0) {
      messageHtml += `🚨 <b>DUE TODAY</b> 🚨\n`;
      dueToday.forEach(i => {
        messageHtml += `• ${i.name} (₹${i.cost || 0})\n`;
      });
      messageHtml += `\n`;
    }

    if (upcoming.length > 0) {
      messageHtml += `⏳ <b>Upcoming (Next 2 Days)</b>\n`;
      upcoming.forEach(i => {
        messageHtml += `• ${i.name} (₹${i.cost || 0})\n`;
      });
      messageHtml += `\n`;
    }

    if (dayOfWeek === 'Monday' && overdue.length > 0) {
      messageHtml += `⚠️ <b>OVERDUE DIGEST</b>\n`;
      overdue.forEach(i => {
        messageHtml += `• ${i.name} (₹${i.cost || 0}) <i>[Due: ${i.nextDue}]</i>\n`;
      });
      messageHtml += `\n`;
    }

    if (messageHtml.trim() === "") {
      console.log("No items triggered for today. Exiting cleanly.");
      dispatchStatus = 'Skipped - No dues found';
    } else {
      messageHtml = `🔔 <b>Fintrack Reminders</b>\n\n` + messageHtml.trim();

      console.log("Dispatching Telegram Notification...");
      const telegramUrl = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
      const tgResponse = await fetch(telegramUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID,
          text: messageHtml,
          parse_mode: 'HTML'
        })
      });

      if (!tgResponse.ok) {
        const errorText = await tgResponse.text();
        throw new Error(`Telegram API failed with HTTP ${tgResponse.status}: ${errorText}`);
      }
      
      dispatchStatus = 'Sent';
      console.log("Notification sent successfully.");
    }
    
    writeSummary();
    process.exit(0);

  } catch (err) {
    console.error('Error executing reminder workflow:', err);
    if (cloudStorageStatus === 'Connecting') cloudStorageStatus = 'Failed';
    dispatchStatus = `Error - ${err.message}`;
    writeSummary();
    process.exit(1);
  }
}

module.exports = {
  evaluateFilterRule,
  filterItems,
  fetchFintrackData,
  getAppliedFiltersSummary,
};

if (require.main === module) run();
