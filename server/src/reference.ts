import type pg from 'pg';

/** Reference data every school needs (not sample data): the course catalogue and the evaluation checklist. */
export const COURSES: [string, string, number, number, number, string, boolean, boolean][] = [
  ['TW', 'Two-Wheeler', 3500, 10, 30, 'scooter', false, false],
  ['CL', 'Car Learner', 7500, 20, 45, 'car', false, false],
  ['CLL', 'Car + Licence', 10500, 20, 45, 'car', true, false],
  ['RF', 'Refresher', 700, 1, 60, 'car', false, true],
];

/**
 * Evaluation criteria. Each criterion is scored 1 to 10 by the instructor after a lesson.
 * 15 criteria per vehicle type, so a learner's total is out of 150 (the RTO readiness score).
 * Scoring 9 or 10 "validates" a criterion: it drops to the bottom of the next forms.
 * [code, name, vehicle, sort, stage (unused, always 1), question, tip, drill]
 */
export const SKILLS: [string, string, string, number, number, string, string, string][] = [
  // ---- cars ----
  ['h_test', 'H-performance (H test)', 'car', 1, 1, 'Drives the H track forward and in reverse without touching a pole or stopping?', 'Use the pole tops as reference points. Steer fully, move slowly and keep the clutch at the biting point.', 'Run the H track 5 times, forward then reverse, with no stops.'],
  ['seatbelt', 'Seatbelt, seat and mirrors', 'car', 2, 1, 'Fastens the seatbelt and sets the seat and mirrors before moving?', 'Make the 3-step check a habit: seat, mirrors, belt, every single time.', 'Exit, re-enter and run the full cockpit check 5 times.'],
  ['headlight', 'Headlight use', 'car', 3, 1, 'Uses headlights, dipper and hazard lights correctly for the conditions?', 'Dip for oncoming traffic, never flash at pedestrians. Lights on in rain and low light.', 'Name and operate every light switch on request, 3 times.'],
  ['indicator', 'Indicator use', 'car', 4, 1, 'Indicates early and cancels it after the turn?', 'Signal at least 3 seconds before turning. Check the stalk is back to centre after.', 'Drive a block with 6 turns, calling out each signal.'],
  ['horn', 'Horn use', 'car', 5, 1, 'Uses the horn sensibly (blind corners, not in silent zones)?', 'The horn is a warning, not a scold. Short tap at blind bends and near cyclists.', 'Tap the horn at 3 marked blind corners.'],
  ['half_clutch', 'Half clutch (biting point)', 'car', 6, 1, 'Finds the half-clutch biting point and holds it smoothly?', 'Lift the clutch slowly until the engine note dips, then hold your foot still.', 'Creep the length of an empty lot on the biting point, 5 runs.'],
  ['gears', 'Gear shifting', 'car', 7, 1, 'Changes gears smoothly without looking down?', 'Clutch fully down, shift, release smoothly. Keep eyes on the road.', 'Shift 1-2-3-4 and back down on a straight road, 5 runs.'],
  ['steering', 'Steering control', 'car', 8, 1, 'Steers smoothly with correct hand position?', 'Hands at 9 and 3. Push-pull steering, do not cross arms.', 'Slow figure-of-eight around two cones.'],
  ['braking', 'Smooth braking', 'car', 9, 1, 'Brakes progressively and stops in the planned spot?', 'Squeeze the brake early and ease off just before stopping to avoid a jerk.', 'Stop at 5 marked lines from 20 km/h with no jerk.'],
  ['hill', 'Hill test (hill start)', 'car', 10, 1, 'Does a hill start without rolling back?', 'Handbrake up, find the biting point, add a little throttle, then release the handbrake.', '8 hill starts on a gentle slope with the handbrake.'],
  ['reverse', 'Reverse parking', 'car', 11, 1, 'Reverse-parks straight without touching the markers?', 'Use reference points: align the side mirror with the bay line, then turn the wheel fully.', 'Reverse into a marked bay 6 times.'],
  ['parallel', 'Parallel parking', 'car', 12, 1, 'Parallel-parks within 3 attempts?', 'Stop alongside the front car, reverse until 45 degrees, straighten, then tuck in.', 'Park between two cones 5 times.'],
  ['junction', 'Junctions and signals', 'car', 13, 1, 'Handles junctions, signals and right of way correctly?', 'Observe, slow, give way, then go. Never rush a yellow light.', 'Do 8 junctions in a quiet area, narrating who has right of way.'],
  ['lane', 'Lane discipline and speed', 'car', 14, 1, 'Holds the lane, matches speed to the road and keeps a safe gap?', 'Look far ahead, not at the bonnet. Keep a 3-second gap.', 'A 10-minute straight drive holding the lane centre at a steady speed.'],
  ['traffic', 'Heavy traffic handling', 'car', 15, 1, 'Stays calm and in control in dense traffic?', 'Keep your gap and use the clutch smoothly. Stay patient.', 'A 15-minute peak-hour drive on a main road.'],
  // ---- scooters ----
  ['s_eight', '8-performance (figure 8)', 'scooter', 1, 1, 'Rides the figure 8 track without touching the lines or putting a foot down?', 'Look through the turn, not at the front wheel. Keep a steady throttle and a little rear brake.', 'Ride the 8 track 5 times each way.'],
  ['s_helmet', 'Helmet and posture', 'scooter', 2, 1, 'Wears the helmet properly and sits with correct posture?', 'Strap tight. Elbows slightly bent, eyes level.', 'Mount, check posture, dismount, 5 times.'],
  ['s_headlight', 'Headlight use', 'scooter', 3, 1, 'Uses the headlight and dipper correctly?', 'Headlight on at all times. Dip for oncoming traffic.', 'Operate each switch on request, 3 times.'],
  ['s_indicator', 'Indicator use', 'scooter', 4, 1, 'Indicates early and switches it off after the turn?', 'Signal early, cancel after. Check the dash light.', 'Ride a loop with 6 turns, signalling every time.'],
  ['s_horn', 'Horn use', 'scooter', 5, 1, 'Uses the horn sensibly?', 'Short tap at blind spots. Avoid constant honking.', 'Practise at 3 blind corners.'],
  ['s_balance', 'Balance and start', 'scooter', 6, 1, 'Balances well at low speed and starts smoothly?', 'Look ahead, not down. Smooth throttle at the start.', 'Slow ride in a straight line between two rows of cones.'],
  ['s_braking', 'Braking', 'scooter', 7, 1, 'Uses both brakes together and stops in a straight line?', 'Apply both brakes together, rear a little firmer on loose roads.', '10 stops from 20 km/h at a marked line.'],
  ['s_turns', 'Turns', 'scooter', 8, 1, 'Takes turns at a safe speed with correct lean?', 'Slow before the turn, lean gently, do not brake mid-turn.', 'Ride 10 left and 10 right turns.'],
  ['s_uturn', 'U-turn', 'scooter', 9, 1, 'Completes a U-turn within the lane without a foot down?', 'Look through the turn, a little rear brake and steady throttle.', '8 U-turns between two lines.'],
  ['s_slope', 'Slope and hill start', 'scooter', 10, 1, 'Starts on a slope without rolling back?', 'Hold the front brake, add throttle smoothly, then release.', '6 slope starts on a gentle incline.'],
  ['s_mirror', 'Mirror and shoulder checks', 'scooter', 11, 1, 'Checks mirrors and looks over the shoulder before moving or turning?', 'Mirror, signal, shoulder check, then move. Every time.', 'Ride a loop narrating each check.'],
  ['s_speed', 'Speed and distance control', 'scooter', 12, 1, 'Matches speed to the road and keeps a safe gap?', 'Ease off early instead of braking late. Read traffic 3 vehicles ahead.', 'Follow a slow vehicle for 5 minutes at a steady gap.'],
  ['s_lane', 'Lane discipline', 'scooter', 13, 1, 'Holds the lane and avoids weaving?', 'Look far ahead and pick a line. Keep clear of the kerb and the centre.', '10-minute straight ride holding the lane.'],
  ['s_parking', 'Parking and stand', 'scooter', 14, 1, 'Parks neatly and uses the stand correctly?', 'Stop parallel to the kerb, switch off, then use the centre stand.', 'Park in a marked bay 5 times.'],
  ['s_traffic', 'Traffic sense', 'scooter', 15, 1, 'Reads traffic and keeps safe spacing?', 'Keep clear of the blind spots of trucks. Watch car doors.', 'A 15-minute ride on a busy road.'],
];

export async function insertReference(pool: pg.Pool) {
  for (const c of COURSES)
    await pool.query('INSERT INTO courses(code,name,price,lessons,lesson_minutes,vehicle_type,includes_licence_help,per_lesson,extra_lesson_price) VALUES($1,$2,$3,$4,$5,$6,$7,$8,450) ON CONFLICT DO NOTHING', c);
  for (const s of SKILLS)
    await pool.query('INSERT INTO skills(code,name,vehicle_type,sort,stage,question,tip,drill) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING', s);
}
