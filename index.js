const axios = require('axios');
const chalk = require('chalk');
const ora = require('ora');
const Table = require('cli-table3');
const fs = require('fs');

class TinderDistanceChecker {
    constructor(authToken) {
        this.authToken = authToken;
        this.api = axios.create({
            baseURL: 'https://api.gotinder.com',
            headers: {
                'X-Auth-Token': authToken,
                'User-Agent': 'Tinder/12.0.0 (iPhone; iOS 14.0; Scale/2.00)',
                'platform': 'ios',
                'Content-Type': 'application/json'
            }
        });
    }

    async getMatches(limit = 100) {
        const spinner = ora('Получение списка матчей...').start();

        try {
            const response = await this.api.get('/v2/matches', {
                params: { count: limit }
            });

            spinner.succeed(`Найдено ${response.data.data.matches.length} матчей`);
            return response.data.data.matches;
        } catch (error) {
            spinner.fail('Ошибка получения матчей');
            console.error(chalk.red('Ошибка API:'), error.response?.data || error.message);
            throw error;
        }
    }

    async getUserLocation() {
        try {
            const response = await this.api.get('/v2/profile');
            const user = response.data.data;
            if (user.pos && user.pos.lat && user.pos.lon) {
                return {
                    lat: user.pos.lat,
                    lon: user.pos.lon
                };
            }
            return null;
        } catch (error) {
            console.error(chalk.yellow('Не удалось получить вашу геолокацию'));
            return null;
        }
    }

    calculateDistance(lat1, lon1, lat2, lon2) {
        const R = 6371; // Радиус Земли в км
        const dLat = this.deg2rad(lat2 - lat1);
        const dLon = this.deg2rad(lon2 - lon1);
        const a =
            Math.sin(dLat/2) * Math.sin(dLat/2) +
            Math.cos(this.deg2rad(lat1)) * Math.cos(this.deg2rad(lat2)) *
            Math.sin(dLon/2) * Math.sin(dLon/2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
        return R * c;
    }

    deg2rad(deg) {
        return deg * (Math.PI/180);
    }

    async getAllMatchesWithDistance() {
        const matches = await this.getMatches(100);
        const myLocation = await this.getUserLocation();

        if (!myLocation) {
            console.error(chalk.red('Не удалось определить ваше местоположение'));
            console.log(chalk.yellow('Убедитесь, что в Tinder включена геолокация'));
            return [];
        }

        console.log(chalk.cyan(`\n📍 Ваше местоположение: ${myLocation.lat.toFixed(4)}, ${myLocation.lon.toFixed(4)}\n`));

        const spinner = ora('Проверка расстояния до каждого собеседника...').start();
        let processed = 0;
        const matchesWithDistance = [];

        for (const match of matches) {
            try {
                // Получаем детальную информацию о пользователе (включая расстояние)
                const userResponse = await this.api.get(`/v2/matches/${match.id}`);
                const userData = userResponse.data.data;
                const person = userData.person || userData.user;

                let distance = null;
                let userLocation = null;

                // Пробуем получить расстояние из ответа API
                if (person.distance_mi !== undefined) {
                    distance = parseFloat(person.distance_mi) * 1.60934; // конвертируем мили в км
                } else if (userData.distance_mi !== undefined) {
                    distance = parseFloat(userData.distance_mi) * 1.60934;
                } else if (person.pos && person.pos.lat && person.pos.lon) {
                    userLocation = {
                        lat: person.pos.lat,
                        lon: person.pos.lon
                    };
                    distance = this.calculateDistance(
                        myLocation.lat, myLocation.lon,
                        userLocation.lat, userLocation.lon
                    );
                }

                matchesWithDistance.push({
                    id: match.id,
                    name: person.name || 'Без имени',
                    age: person.age || '?',
                    distance: distance,
                    location: userLocation,
                    bio: person.bio ? person.bio.substring(0, 100) : '',
                    photos: person.photos || []
                });

                processed++;
                spinner.text = `Обработано ${processed}/${matches.length} профилей...`;

                // Небольшая задержка, чтобы не перегружать API
                await new Promise(resolve => setTimeout(resolve, 500));

            } catch (error) {
                // Просто пропускаем ошибочные профили
                matchesWithDistance.push({
                    name: match.person?.name || 'Неизвестный',
                    distance: null,
                    error: true
                });
                processed++;
            }
        }

        spinner.succeed(`Обработано ${processed} профилей`);
        return matchesWithDistance;
    }

    displayResults(matches) {
        // Фильтруем только те, где есть расстояние
        const withDistance = matches.filter(m => m.distance !== null && !m.error);

        // Сортируем по расстоянию
        withDistance.sort((a, b) => a.distance - b.distance);

        // Близкие контакты (до 5 км)
        const nearby = withDistance.filter(m => m.distance <= 5);

        console.log(chalk.green.bold('\n📊 РЕЗУЛЬТАТЫ\n'));

        if (nearby.length > 0) {
            console.log(chalk.yellow.bold(`🔥 Рядом с вами (до 5 км): ${nearby.length} человек(а)\n`));

            const table = new Table({
                head: ['Имя', 'Возраст', 'Расстояние', 'О себе'],
                colWidths: [20, 8, 15, 40]
            });

            nearby.forEach(m => {
                table.push([
                    m.name,
                    m.age,
                    `${m.distance.toFixed(1)} км`,
                    m.bio.substring(0, 37) + (m.bio.length > 37 ? '...' : '')
                ]);
            });

            console.log(table.toString());
        }

        // Все контакты с расстоянием
        console.log(chalk.blue.bold(`\n📋 Полный список (${withDistance.length} человек, у кого удалось определить расстояние):\n`));

        const fullTable = new Table({
            head: ['Имя', 'Возраст', 'Расстояние'],
            colWidths: [25, 8, 15]
        });

        withDistance.forEach(m => {
            fullTable.push([
                m.name,
                m.age,
                m.distance < 1 ? `${(m.distance * 1000).toFixed(0)} м` : `${m.distance.toFixed(1)} км`
            ]);
        });

        console.log(fullTable.toString());

        // Сохраняем результат в файл
        const output = {
            timestamp: new Date().toISOString(),
            yourLocation: null, // можно добавить
            nearby: nearby.map(m => ({ name: m.name, distance: m.distance, age: m.age })),
            all: withDistance.map(m => ({ name: m.name, distance: m.distance, age: m.age }))
        };

        fs.writeFileSync('results.json', JSON.stringify(output, null, 2));
        console.log(chalk.green(`\n✅ Результаты сохранены в results.json`));

        return nearby;
    }
}

// Основная функция
async function main() {
    console.log(chalk.cyan.bold('\n🔍 Tinder Distance Checker\n'));
    console.log(chalk.gray('Проверяет расстояние до всех ваших собеседников\n'));

    // Получаем токен из аргументов командной строки или из файла
    let authToken = process.argv[2];

    if (!authToken) {
        // Пробуем прочитать из файла token.txt
        try {
            authToken = fs.readFileSync('token.txt', 'utf8').trim();
            console.log(chalk.gray('✅ Токен загружен из token.txt'));
        } catch (e) {
            console.log(chalk.red.bold('\n❌ Токен аутентификации не найден!\n'));
            console.log(chalk.yellow('Как получить токен:'));
            console.log('1. Откройте Tinder в браузере: https://tinder.com/app/recs');
            console.log('2. Нажмите F12 для открытия DevTools');
            console.log('3. Перейдите на вкладку Network (Сеть)');
            console.log('4. Обновите страницу');
            console.log('5. Найдите любой запрос к api.gotinder.com');
            console.log('6. В заголовках запроса найдите X-Auth-Token');
            console.log('7. Скопируйте его и передайте как аргумент или сохраните в token.txt\n');
            console.log(chalk.cyan('Использование: node index.js ВАШ_ТОКЕН'));
            console.log(chalk.cyan('Или: echo "ВАШ_ТОКЕН" > token.txt && node index.js\n'));
            process.exit(1);
        }
    }

    const checker = new TinderDistanceChecker(authToken);

    try {
        const matches = await checker.getAllMatchesWithDistance();

        if (matches.length === 0) {
            console.log(chalk.yellow('Нет активных матчей или ошибка получения данных'));
            return;
        }

        const nearby = checker.displayResults(matches);

        if (nearby.length > 0) {
            console.log(chalk.green.bold('\n💡 Рекомендация:'));
            console.log(chalk.white('Эти люди находятся рядом с вами прямо сейчас!'));
            console.log(chalk.white('Откройте Tinder и напишите им: "Привет, я снова в городе!"\n'));
        }

    } catch (error) {
        console.error(chalk.red('\n❌ Ошибка:'), error.message);
        if (error.response?.status === 401) {
            console.log(chalk.yellow('\nТокен недействителен. Получите новый через браузер.'));
        }
    }
}

// Запускаем
main().catch(console.error);