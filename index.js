import 'dotenv/config';
import OpenAI from 'openai';
import readlineSync from 'readline-sync';
import { eq, ilike } from 'drizzle-orm';
import { db } from './db/index.js';
import { todosTable } from './db/schema.js';

const openai = new OpenAI();

async function getAllTodos() {
    return await db.select().from(todosTable);
}

async function createTodo(todoText) {
    const [row] = await db.insert(todosTable).values({ todo: todoText }).returning();
    return row;
}

async function searchTodos(searchTerm) {
    return await db.select().from(todosTable).where(ilike(todosTable.todo, `%${searchTerm}%`));
}

async function deleteTodoById(todoId) {
    const deleted = await db.delete(todosTable).where(eq(todosTable.id, Number(todoId))).returning();
    return deleted.length ? `Deleted todo ${todoId}` : `No todo found with id ${todoId}`;
}

const tools = { getAllTodos, createTodo, searchTodos, deleteTodoById };

const SYSTEM_PROMPT = `You are a todo-manager AI assistant that works in these states:
START, PLAN, ACTION, OBSERVATION, OUTPUT.
Wait for the user's request, PLAN which tool to use, take an ACTION, wait for the OBSERVATION, then give the OUTPUT.
Respond with exactly ONE JSON object per turn. Never include text outside the JSON.

JSON formats:
{ "type": "plan", "plan": "<short reasoning>" }
{ "type": "action", "function": "<tool name>", "input": "<single string argument, or empty string>" }
{ "type": "output", "output": "<final answer for the user>" }

After an action, you will receive: { "type": "observation", "observation": <tool result> }

Todo DB schema:
- id: integer, primary key
- todo: text
- created_at, updated_at: timestamps

Available tools:
- getAllTodos: returns all todos. input: ""
- createTodo: adds a todo. input: the todo text
- searchTodos: finds todos containing a term. input: the search term
- deleteTodoById: deletes a todo. input: the todo id (a number as a string)

Example:
User: Add a todo to buy milk
{ "type": "plan", "plan": "I should call createTodo with the text." }
{ "type": "action", "function": "createTodo", "input": "Buy milk" }
{ "type": "observation", "observation": { "id": 1, "todo": "Buy milk" } }
{ "type": "output", "output": "I've added 'Buy milk' to your todos." }
`;

const messages = [{ role: 'system', content: SYSTEM_PROMPT }];
const MAX_STEPS = 8; // safety limit so a bug can't loop and burn credit

while (true) {
    const userInput = readlineSync.question('\nUser (type "exit" to quit): ');
    if (userInput.trim().toLowerCase() === 'exit') break;

    messages.push({ role: 'user', content: userInput });

    for (let step = 0; step < MAX_STEPS; step++) {
        const chat = await openai.chat.completions.create({
            model: 'gpt-4o-mini',
            messages,
            response_format: { type: 'json_object' },
            temperature: 0.5,
            max_tokens: 500,
        });

        const result = chat.choices[0].message.content;
        messages.push({ role: 'assistant', content: result });

        let action;
        try {
            action = JSON.parse(result);
        } catch {
            console.log('Model returned invalid JSON:', result);
            break;
        }

        if (action.type === 'plan') {
            console.log('Plan:', action.plan);
        } else if (action.type === 'action') {
            const fn = tools[action.function];
            if (!fn) {
                messages.push({
                    role: 'user',
                    content: JSON.stringify({ type: 'observation', observation: `Unknown tool: ${action.function}` }),
                });
                continue;
            }
            let observation;
            try {
                observation = await fn(action.input);
            } catch (err) {
                observation = `Tool error: ${err.message}`;
            }
            messages.push({
                role: 'user',
                content: JSON.stringify({ type: 'observation', observation }),
            });
        } else if (action.type === 'output') {
            console.log('AI:', action.output);
            break;
        }
    }
}