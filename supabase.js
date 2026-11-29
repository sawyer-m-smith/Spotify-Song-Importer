const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = 'https://lnkexwkymxlkcfjrgpeo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_IiQ_Q1qKCSAu1Fb2M5wUvg_KcjKSKyT';

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

module.exports = supabase;