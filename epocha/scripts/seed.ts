import { DataSource } from 'typeorm';
import { Users } from '../src/epocha/entities/user.entity';
import { ArchaismDicts } from '../src/epocha/entities/archaism_dict.entity';
import { DictLikes } from '../src/epocha/entities/dict_like.entity';
import { hashPassword } from '../src/auth/password';

const COUNT = Number(process.argv[2] ?? 100000);
const SEED_USERS = ['seed_user1', 'seed_user2', 'seed_user3'];

const dataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5432', 10),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
  entities: [Users, ArchaismDicts, DictLikes],
});

const KINDS = ['Словарь', 'Глоссарий', 'Лексикон', 'Тезаурус', 'Справочник', 'Указатель'];
const TOPICS = [
  'архаизмов', 'историзмов', 'старославянизмов', 'канцеляризмов', 'военной лексики',
  'морских терминов', 'купеческой лексики', 'церковной лексики', 'придворной лексики',
  'крестьянского быта', 'ремёсел', 'мер и весов', 'чинов и званий', 'одежды и утвари',
];
const CENTURIES = ['XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];

const sqlArray = (items: string[]) => `ARRAY[${items.map((s) => `'${s}'`).join(',')}]`;

async function run() {
  await dataSource.initialize();

  const users = dataSource.getRepository(Users);
  for (const username of SEED_USERS) {
    if (!(await users.findOne({ where: { username } }))) {
      await users.save(users.create({ username, password: await hashPassword('password') }));
    }
  }
  const userIds = (await users.find({ where: SEED_USERS.map((username) => ({ username })) })).map((u) => u.id);

  const started = Date.now();
  await dataSource.query(
    `
    INSERT INTO archaism_dicts (title, description, "imageUrl", "videoUrl", "startDate", "endDate",
                                status, "createdAt", "publishedAt", "userId")
    SELECT
      k.kinds[1 + floor(random() * array_length(k.kinds, 1))::int] || ' ' ||
      k.topics[1 + floor(random() * array_length(k.topics, 1))::int] || ' ' ||
      k.centuries[least(10, greatest(1, extract(year FROM g.start_date)::int / 100 - 9))] || ' в.',
      'Сгенерированный словарь №' || g.n || ' для проверки пагинации и индексов.',
      'http://localhost:9000/media/' || (1 + g.n % 5) || '.jpg',
      'http://localhost:9000/media/' || (1 + g.n % 5) || '_vid.mp4',
      g.start_date,
      g.start_date + (3650 + floor(random() * 36500))::int,
      CASE WHEN random() < 0.95 THEN 'published' ELSE 'deleted' END,
      now() - (random() * interval '365 days'),
      now() - (random() * interval '365 days'),
      ($1::int[])[1 + floor(random() * array_length($1::int[], 1))::int]
    FROM (
      SELECT n, date '1000-01-01' + floor(random() * 340000)::int AS start_date
      FROM generate_series(1, $2::int) AS n
    ) g,
    (SELECT ${sqlArray(KINDS)} AS kinds, ${sqlArray(TOPICS)} AS topics, ${sqlArray(CENTURIES)} AS centuries) k
    `,
    [userIds, COUNT],
  );

  await dataSource.query('ANALYZE archaism_dicts');
  const [{ count }] = await dataSource.query('SELECT count(*)::int AS count FROM archaism_dicts');
  console.log(`Добавлено ${COUNT} словарей за ${((Date.now() - started) / 1000).toFixed(1)} с, всего в таблице: ${count}`);
  await dataSource.destroy();
  process.exit(0);
}

run().catch((err) => {
  console.error('Ошибка генерации данных:', err);
  process.exit(1);
});
