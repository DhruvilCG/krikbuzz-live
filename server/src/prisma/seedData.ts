/** Fictional franchises and players. Any resemblance to real people is coincidental. */
type Row = [name: string, role: 'BAT' | 'BOWL' | 'AR' | 'WK', hand: 'R' | 'L', style: string | null, bat: number, bowl: number];
export interface SeedTeam { name: string; short: string; city: string; primary: string; secondary: string; players: Row[] }

const FAST = 'Right-arm fast';
const LFAST = 'Left-arm fast';
const MED = 'Right-arm medium';
const OFF = 'Off spin';
const LEG = 'Leg spin';
const SLA = 'Left-arm orthodox spin';

export const TEAMS: SeedTeam[] = [
  { name: 'Mumbai Mariners', short: 'MUM', city: 'Mumbai', primary: '#1d6fe0', secondary: '#f5c451', players: [
    ['Aarav Deshmukh', 'BAT', 'R', null, 82, 10], ['Kabir Sawant', 'BAT', 'L', null, 78, 12], ['Rohan Talpade', 'BAT', 'R', null, 85, 15],
    ['Ishaan Kulkarni', 'WK', 'R', null, 74, 5], ['Vivaan Pednekar', 'AR', 'R', MED, 70, 62], ['Neil Fernandes', 'AR', 'L', SLA, 64, 66],
    ['Tejas Gaikwad', 'AR', 'R', FAST, 55, 70], ['Omkar Shirke', 'BOWL', 'R', LEG, 32, 78], ['Yash Bhosale', 'BOWL', 'R', FAST, 22, 82],
    ['Farhan Merchant', 'BOWL', 'L', LFAST, 15, 80], ['Pranav Jadhav', 'BOWL', 'R', MED, 12, 74]] },
  { name: 'Delhi Dragoons', short: 'DEL', city: 'Delhi', primary: '#d5343c', secondary: '#f2f4f8', players: [
    ['Arjun Malhotra', 'BAT', 'R', null, 84, 8], ['Dhruv Bhatia', 'BAT', 'R', null, 76, 14], ['Karan Sehrawat', 'BAT', 'L', null, 80, 10],
    ['Nikhil Chaudhary', 'AR', 'R', OFF, 72, 64], ['Sahil Khurana', 'WK', 'R', null, 73, 5], ['Aman Tokas', 'AR', 'R', FAST, 60, 68],
    ['Ritvik Saini', 'AR', 'L', SLA, 58, 70], ['Harshit Dagar', 'BOWL', 'R', FAST, 28, 81], ['Lakshay Yadav', 'BOWL', 'R', LEG, 20, 77],
    ['Mohit Rawat', 'BOWL', 'R', MED, 16, 75], ['Imran Qureshi', 'BOWL', 'L', LFAST, 10, 83]] },
  { name: 'Bengaluru Blazers', short: 'BLR', city: 'Bengaluru', primary: '#f0642f', secondary: '#1b1f2a', players: [
    ['Advait Hegde', 'BAT', 'L', null, 83, 10], ['Manish Gowda', 'BAT', 'R', null, 77, 12], ['Siddharth Rao', 'WK', 'R', null, 79, 5],
    ['Varun Shetty', 'BAT', 'R', null, 81, 18], ['Chetan Naik', 'AR', 'R', OFF, 68, 63], ['Akash Poojary', 'AR', 'R', MED, 63, 67],
    ['Dev Kamath', 'AR', 'L', LFAST, 50, 72], ['Rakshit Bhat', 'BOWL', 'R', LEG, 30, 79], ['Suhas Reddy', 'BOWL', 'R', FAST, 24, 80],
    ['Tarun Prabhu', 'BOWL', 'R', FAST, 14, 78], ['Joel Dsouza', 'BOWL', 'R', MED, 11, 73]] },
  { name: 'Chennai Cyclones', short: 'CHE', city: 'Chennai', primary: '#f4b41a', secondary: '#1f3a93', players: [
    ['Karthik Subramaniam', 'BAT', 'R', null, 81, 9], ['Ashwath Narayanan', 'BAT', 'L', null, 79, 11], ['Vignesh Raman', 'BAT', 'R', null, 78, 16],
    ['Surya Prakash', 'AR', 'R', OFF, 73, 66], ['Gokul Krishnan', 'WK', 'R', null, 75, 5], ['Aditya Balaji', 'AR', 'L', SLA, 62, 71],
    ['Naveen Selvam', 'AR', 'R', MED, 57, 69], ['Bharath Murugan', 'BOWL', 'R', FAST, 26, 80], ['Dinesh Anand', 'BOWL', 'R', LEG, 21, 82],
    ['Prem Chandran', 'BOWL', 'L', LFAST, 13, 77], ['Santosh Iyer', 'BOWL', 'R', FAST, 9, 76]] },
  { name: 'Kolkata Comets', short: 'KOL', city: 'Kolkata', primary: '#7b3fe4', secondary: '#f3d27a', players: [
    ['Soham Banerjee', 'BAT', 'R', null, 80, 10], ['Ritam Ghosh', 'BAT', 'L', null, 82, 13], ['Anik Chatterjee', 'WK', 'R', null, 77, 5],
    ['Debjit Sen', 'BAT', 'R', null, 76, 17], ['Arko Mukherjee', 'AR', 'R', MED, 69, 65], ['Shayan Dutta', 'AR', 'R', LEG, 61, 72],
    ['Rahul Mondal', 'AR', 'L', SLA, 54, 68], ['Aritra Pal', 'BOWL', 'R', FAST, 27, 79], ['Sayan Biswas', 'BOWL', 'R', FAST, 18, 83],
    ['Tuhin Roy', 'BOWL', 'R', OFF, 17, 76], ['Nayan Das', 'BOWL', 'L', LFAST, 8, 78]] },
  { name: 'Hyderabad Hawks', short: 'HYD', city: 'Hyderabad', primary: '#0fa37f', secondary: '#ffe08a', players: [
    ['Rishi Vardhan', 'BAT', 'R', null, 83, 9], ['Abhinav Teja', 'BAT', 'R', null, 77, 12], ['Zaid Hussain', 'BAT', 'L', null, 79, 14],
    ['Sreekar Varma', 'WK', 'R', null, 76, 5], ['Pavan Kalyanam', 'AR', 'R', OFF, 71, 64], ['Uday Naidu', 'AR', 'R', FAST, 59, 71],
    ['Mir Sameer', 'AR', 'L', SLA, 56, 69], ['Charan Goud', 'BOWL', 'R', LEG, 29, 80], ['Rayyan Ali', 'BOWL', 'R', FAST, 23, 81],
    ['Kiran Babu', 'BOWL', 'R', MED, 15, 74], ['Vamsi Chowdary', 'BOWL', 'L', LFAST, 10, 79]] },
];
/** Batting-order index of each side's captain. */
export const CAPTAINS: Record<string, number> = { MUM: 2, DEL: 0, BLR: 3, CHE: 3, KOL: 1, HYD: 4 };
export const ROLES = { BAT: 'BATTER', BOWL: 'BOWLER', AR: 'ALL_ROUNDER', WK: 'WICKET_KEEPER' } as const;
